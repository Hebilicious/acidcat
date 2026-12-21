package cli

import (
	"slices"
	"strings"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/template"
)

type OutputKindTag string

const (
	OutputKindNone     OutputKindTag = "none"
	OutputKindDocument OutputKindTag = "document"
	OutputKindOther    OutputKindTag = "other"
)

type OutputKind struct {
	Kind      OutputKindTag
	MediaType string
}

func OutputKindOf(output map[string]any, types map[string]map[string]any) OutputKind {
	if output == nil {
		return OutputKind{Kind: OutputKindNone}
	}
	schemas := []map[string]any{output}
	if name, ok := acidcat.ReferenceName(output); ok {
		if referred, exists := types[name]; exists {
			schemas = append(schemas, referred)
		}
	}
	var declared []any
	for _, schema := range schemas {
		if kind, exists := schema["type"]; exists {
			declared = append(declared, kind)
		}
	}
	isString := len(declared) > 0
	for _, kind := range declared {
		s, ok := kind.(string)
		if !ok || s != "string" {
			isString = false
			break
		}
	}
	var mediaType string
	hasMediaType := false
	for _, schema := range schemas {
		if raw, exists := schema["contentMediaType"]; exists {
			if s, ok := raw.(string); ok {
				mediaType = s
				hasMediaType = true
			}
			break
		}
	}
	if isString && hasMediaType {
		return OutputKind{Kind: OutputKindDocument, MediaType: mediaType}
	}
	return OutputKind{Kind: OutputKindOther}
}

type Written string

const (
	WrittenNothing  Written = "nothing"
	WrittenForm     Written = "form"
	WrittenDocument Written = "document"
)

func WrittenOf(outcome acidcat.Outcome, kind OutputKind) Written {
	if outcome.Kind == acidcat.OutcomeValue {
		switch kind.Kind {
		case OutputKindNone:
			return WrittenNothing
		case OutputKindDocument:
			return WrittenDocument
		}
	}
	return WrittenForm
}

type OutputDefault string

const (
	OutputDefaultJSON OutputDefault = "json"
	OutputDefaultAuto OutputDefault = "auto"
)

type OutputValue struct {
	Value string
	Form  OutputForm
}

type FlagOwner struct {
	Name        string
	Description string
}

type outputFlag struct {
	names    []string
	isValues bool
	form     OutputForm
	values   []OutputValue
}

type CLIOutput struct {
	flags        []outputFlag
	defaultForm  OutputDefault
	formats      *CLIFormats
	hasExplicitD bool
}

func NewCLIOutput() *CLIOutput {
	return &CLIOutput{
		defaultForm: OutputDefaultJSON,
		formats:     NewCLIFormats(),
	}
}

func (o *CLIOutput) Switch(names []string, form OutputForm) *CLIOutput {
	copied := append([]string(nil), names...)
	o.flags = append(o.flags, outputFlag{
		names: copied,
		form:  form,
	})
	return o
}

func (o *CLIOutput) Values(names []string, values []OutputValue) *CLIOutput {
	copiedNames := append([]string(nil), names...)
	copiedValues := append([]OutputValue(nil), values...)
	o.flags = append(o.flags, outputFlag{
		names:    copiedNames,
		isValues: true,
		values:   copiedValues,
	})
	return o
}

func (o *CLIOutput) DefaultForm(def OutputDefault) *CLIOutput {
	o.defaultForm = def
	o.hasExplicitD = true
	return o
}

func (o *CLIOutput) Formats(formats *CLIFormats) *CLIOutput {
	if formats == nil {
		o.formats = NewCLIFormats()
	} else {
		o.formats = formats
	}
	return o
}

func (o *CLIOutput) Problems(otherFlags []FlagOwner) []string {
	var problems []string
	var seen []string
	for _, flag := range o.flags {
		if len(flag.names) == 0 {
			problems = append(problems, facts.NoNameMessage)
		}
		for _, name := range flag.names {
			if !isLongOutputFlagName(name) && !isShortOutputFlagName(name) {
				problems = append(problems, template.Fill(facts.BadNameMessage, map[string]string{"name": name}))
				continue
			}
			if slices.Contains(seen, name) {
				problems = append(problems, template.Fill(facts.SameAsOutputFlagMessage, map[string]string{"name": name}))
			}
			seen = append(seen, name)
			for _, other := range otherFlags {
				if other.Name == name {
					problems = append(problems, template.Fill(facts.SameAsOtherMessage, map[string]string{
						"name":  name,
						"other": other.Description,
					}))
					break
				}
			}
		}
		if len(flag.names) > 0 && flag.isValues && len(flag.values) == 0 {
			problems = append(problems, template.Fill(facts.NoValuesMessage, map[string]string{"name": flag.names[0]}))
		}
	}
	return problems
}

func (o *CLIOutput) HelpLines() []string {
	lines := make([]string, 0, len(o.flags))
	for _, flag := range o.flags {
		names := strings.Join(flag.names, facts.NameSeparator)
		if !flag.isValues {
			lines = append(lines, template.Fill(facts.SwitchHelpMessage, map[string]string{
				"names": names,
				"form":  formName(flag.form),
			}))
			continue
		}
		sorted := sortedOutputValues(flag.values)
		words := make([]string, len(sorted))
		meanings := make([]string, len(sorted))
		for i, v := range sorted {
			words[i] = v.Value
			meanings[i] = template.Fill(facts.MeaningMessage, map[string]string{
				"value": v.Value,
				"form":  formName(v.Form),
			})
		}
		lines = append(lines, template.Fill(facts.ValuesHelpMessage, map[string]string{
			"names":    names,
			"values":   strings.Join(words, facts.ValueSeparator),
			"meanings": joinWithWord(meanings, facts.AndWord),
		}))
	}
	return lines
}

func (o *CLIOutput) Decide(args []string, auto func() OutputForm) (OutputForm, []string, int, string) {
	form, rest, _, code, errMsg := o.decideWith(args, auto, nil)
	return form, rest, code, errMsg
}

func (o *CLIOutput) decideWith(args []string, auto func() OutputForm, valueFlagsOf func([]string) []string) (OutputForm, []string, bool, int, string) {
	chosen, hasChosen, rest, explicitJSON, errMsg := o.chooseWith(args, valueFlagsOf)
	if errMsg != "" {
		return "", nil, false, facts.InvalidInputExitCode, errMsg
	}
	if hasChosen {
		return chosen, rest, explicitJSON, 0, ""
	}
	if o.defaultForm == OutputDefaultAuto {
		return auto(), rest, explicitJSON, 0, ""
	}
	return OutputFormJSON, rest, explicitJSON, 0, ""
}

func (o *CLIOutput) Choose(args []string) (OutputForm, bool, []string, string) {
	form, hasForm, rest, _, errMsg := o.chooseWith(args, nil)
	return form, hasForm, rest, errMsg
}

func (o *CLIOutput) chooseWith(args []string, valueFlagsOf func([]string) []string) (OutputForm, bool, []string, bool, string) {
	rest := []string{}
	var form OutputForm
	hasForm := false
	explicitJSON := false
	allowShortHelp := true
	for idx := range o.flags {
		if slices.Contains(o.flags[idx].names, "-h") {
			allowShortHelp = false
			break
		}
	}
	isHelpArg := func(arg string) bool {
		return arg == "--help" || (allowShortHelp && arg == "-h")
	}
	items := programArguments(args)
	for i := 0; i < len(items); i++ {
		arg := items[i]
		if arg == "--" {
			rest = append(rest, items[i:]...)
			break
		}
		name := arg
		hasInline := false
		var inline string
		if strings.HasPrefix(arg, "--") {
			if before, after, ok := strings.Cut(arg, "="); ok {
				name = before
				inline = after
				hasInline = true
			}
		}
		var matched *outputFlag
		for idx := range o.flags {
			if slices.Contains(o.flags[idx].names, name) {
				matched = &o.flags[idx]
				break
			}
		}
		if matched == nil {
			rest = append(rest, arg)
			if !hasInline && valueFlagsOf != nil && slices.Contains(valueFlagsOf(rest), arg) && i+1 < len(items) && !isHelpArg(items[i+1]) {
				i++
				rest = append(rest, items[i])
			}
			continue
		}
		if !matched.isValues {
			if !hasInline {
				form = matched.form
				hasForm = true
				if name == "--json" {
					explicitJSON = true
				}
			} else {
				rest = append(rest, arg)
			}
			continue
		}
		if !hasInline && i+1 < len(items) && isHelpArg(items[i+1]) {
			continue
		}
		var val string
		hasVal := false
		if hasInline {
			val = inline
			hasVal = true
		} else if i+1 < len(items) {
			i++
			val = items[i]
			hasVal = true
		}
		found := false
		if hasVal {
			for _, candidate := range matched.values {
				if candidate.Value == val {
					form = candidate.Form
					hasForm = true
					found = true
					break
				}
			}
		}
		if !found {
			sorted := sortedOutputValues(matched.values)
			words := make([]string, len(sorted))
			for j, v := range sorted {
				words[j] = v.Value
			}
			return "", false, nil, false, template.Fill(facts.BadValueMessage, map[string]string{
				"name":   name,
				"values": joinWithWord(words, facts.OrWord),
			})
		}
	}
	return form, hasForm, rest, explicitJSON, ""
}

func programArguments(args []string) []string {
	if len(args) > 0 && args[0] == "--" {
		return args[1:]
	}
	return args
}

func joinWithWord(values []string, word string) string {
	if len(values) == 0 {
		return ""
	}
	if len(values) == 1 {
		return values[0]
	}
	return strings.Join(values[:len(values)-1], facts.ListSeparator) + " " + word + " " + values[len(values)-1]
}

func sortedOutputValues(values []OutputValue) []OutputValue {
	out := append([]OutputValue(nil), values...)
	slices.SortFunc(out, func(a, b OutputValue) int {
		return strings.Compare(a.Value, b.Value)
	})
	return out
}

func formName(form OutputForm) string {
	if form == OutputFormHuman {
		return facts.HumanFormName
	}
	return facts.JSONFormName
}

func isLongOutputFlagName(name string) bool {
	word, ok := strings.CutPrefix(name, "--")
	if !ok {
		return false
	}
	return isWord(word)
}

func isShortOutputFlagName(name string) bool {
	if len(name) != 2 || name[0] != '-' {
		return false
	}
	c := name[1]
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}
