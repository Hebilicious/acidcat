package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	catalogpkg "github.com/Hebilicious/acidcat/packages/catalog/go"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/template"
)

const (
	ExitValue             = facts.ExitValue
	ExitFailure           = facts.ExitFailure
	ExitUnknownCapability = facts.ExitUnknownCapability
	ExitInvalidInput      = facts.ExitInvalidInput
	ExitUnavailable       = facts.ExitUnavailable
	ExitInternal          = facts.ExitInternal
	ExitUnauthenticated   = facts.ExitUnauthenticated
	ExitForbidden         = facts.ExitForbidden
	ExitRateLimited       = facts.ExitRateLimited
	ExitCancelled         = facts.ExitCancelled
)

type StandardInputKind string

const (
	StandardInputNone     StandardInputKind = "none"
	StandardInputDocument StandardInputKind = "document"
	StandardInputJSON     StandardInputKind = "json"
)

const fromStandardInput = "-"

func StandardInputOf(property map[string]any, defs map[string]map[string]any) StandardInputKind {
	resolved := acidcat.Resolve(property, defs)
	_, isEnum := stringEnumOf(resolved)
	kind, _ := resolved["type"].(string)
	_, isRepeated := repeatedItemsOf(resolved, defs)
	if isEnum || kind == "boolean" || kind == "integer" || kind == "number" || isRepeated {
		return StandardInputNone
	}
	if kind != "string" {
		return StandardInputJSON
	}
	if OutputKindOf(property, defs).Kind == OutputKindDocument {
		return StandardInputDocument
	}
	return StandardInputNone
}

type CLIIO struct {
	Stdout func(string)
	Stderr func(string)
	Write  func(string)
	Stdin  func() ([]byte, error)
	Ctx    context.Context
}

func StandardIO(ctx context.Context) *CLIIO {
	if ctx == nil {
		ctx = context.Background()
	}
	return &CLIIO{
		Stdout: func(text string) {
			_, _ = fmt.Fprintln(os.Stdout, text)
		},
		Stderr: func(text string) {
			_, _ = fmt.Fprintln(os.Stderr, text)
		},
		Write: func(text string) {
			_, _ = io.WriteString(os.Stdout, text)
		},
		Stdin: func() ([]byte, error) {
			return io.ReadAll(os.Stdin)
		},
		Ctx: ctx,
	}
}

type CLIOptions struct {
	Name           string
	Version        string
	Target         string
	Description    string
	Output         *CLIOutput
	AutoForm       *OutputForm
	Color          *bool
	Pretty         *bool
	InterruptGrace time.Duration
	Attachments    acidcat.AttachmentStore
}

func NewCLIOptions(name, version string) CLIOptions {
	return CLIOptions{
		Name:           name,
		Version:        version,
		Target:         "cli",
		InterruptGrace: InterruptGrace,
	}
}

func (o CLIOptions) WithOutput(output *CLIOutput) CLIOptions {
	o.Output = output
	return o
}

func (o CLIOptions) WithInterruptGrace(grace time.Duration) CLIOptions {
	o.InterruptGrace = grace
	return o
}

func CLIMain[C any](app *acidcat.Application[C], appCtx C, options CLIOptions) {
	code := RunCLIProcess(app, appCtx, options, os.Args[1:])
	os.Exit(code)
}

func RunCLIProcess[C any](app *acidcat.Application[C], appCtx C, options CLIOptions, args []string) int {
	fi, err := os.Stdout.Stat()
	isTerminal := err == nil && (fi.Mode()&os.ModeCharDevice) != 0
	env := os.LookupEnv
	if options.AutoForm == nil {
		f := OutputFormFromEnv(isTerminal, env)
		options.AutoForm = &f
	}
	if options.Color == nil {
		c := OutputColorFromEnv(isTerminal, env)
		options.Color = &c
	}
	if options.Pretty == nil {
		p := isTerminal
		options.Pretty = &p
	}
	grace := options.InterruptGrace
	if grace <= 0 {
		grace = InterruptGrace
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop := listenForInterrupt(cancel, grace)
	defer stop()

	ioCfg := StandardIO(ctx)
	code, problem := RunCLI(app, appCtx, options, args, ioCfg)
	if problem != "" {
		ioCfg.Stderr(problem)
		return ExitInternal
	}
	return code
}

type usageError struct {
	message string
	code    int
}

func newUsageError(message string, code int) *usageError {
	return &usageError{message: message, code: code}
}

func RunCLI[C any](
	app *acidcat.Application[C],
	appCtx C,
	options CLIOptions,
	args []string,
	ioCfg *CLIIO,
) (int, string) {
	target := options.Target
	if target == "" {
		target = "cli"
	}
	if ioCfg == nil {
		ioCfg = StandardIO(context.Background())
	}
	if ioCfg.Ctx == nil {
		ioCfg.Ctx = context.Background()
	}

	fullCatalog := app.Catalog()
	catalog := app.TargetCatalog(target)
	var sessionOpts []acidcat.SessionOption
	if options.Attachments != nil {
		sessionOpts = append(sessionOpts, acidcat.WithAttachmentStore(options.Attachments))
	}
	session := acidcat.OpenSession(app, target, appCtx, sessionOpts...)
	defer session.Close()
	var provider acidcat.Provider = session
	uploadAttachment := func(capabilityID string, spec string) (string, *usageError) {
		return uploadCLIAttachment(ioCfg, session, capabilityID, spec)
	}

	capabilities := objectAt(catalog, "capabilities")
	events := objectAt(catalog, "events")
	capabilityIDs := app.TargetCapabilityIDs(target)
	eventIDs := app.TargetEventIDs(target)
	types := defsMap(catalog)

	type commandEntry struct {
		id   string
		path []string
	}
	commands := make([]commandEntry, len(capabilityIDs))
	paths := make([][]string, len(capabilityIDs))
	for i, id := range capabilityIDs {
		p := strings.Split(id, ".")
		commands[i] = commandEntry{id: id, path: p}
		paths[i] = p
	}

	for _, cmd := range commands {
		for _, other := range commands {
			if len(other.path) > len(cmd.path) && sliceStartsWith(other.path, cmd.path) {
				return 0, template.Fill(facts.SharedPrefixMessage, map[string]string{
					"command": strings.Join(cmd.path, " "),
					"longer":  strings.Join(other.path, " "),
				})
			}
		}
	}

	if flagErrors := checkCLIFlags(fullCatalog, target); len(flagErrors) > 0 {
		return 0, strings.Join(flagErrors, "\n")
	}
	fc := flagCaseOf(catalog, target)

	aliasRes := checkAliases(catalog, target)
	if len(aliasRes.errors) > 0 {
		return 0, strings.Join(aliasRes.errors, "\n")
	}

	formats := NewCLIFormats()
	if options.Output != nil && options.Output.formats != nil {
		formats = options.Output.formats
	}
	var failureTags []string
	for _, id := range capabilityIDs {
		entry, _ := capabilities[id].(map[string]any)
		for tag := range objectAt(entry, "failures") {
			if !slices.Contains(failureTags, tag) {
				failureTags = append(failureTags, tag)
			}
		}
	}
	if formatErrors := formats.Problems(target, capabilityIDs, eventIDs, failureTags...); len(formatErrors) > 0 {
		return 0, strings.Join(formatErrors, "\n")
	}
	if options.Output != nil {
		if outputErrors := options.Output.Problems(takenFlags(catalog, target, aliasRes.aliases, fc)); len(outputErrors) > 0 {
			return 0, strings.Join(outputErrors, "\n")
		}
	}

	cmdFlags := func(id string) cliFlagConfig {
		return cliFlagConfig{flagCase: fc, flagSets: flagSetsOf(catalog, target, id)}
	}
	aliasFlags := func(a *aliasEntry) cliFlagConfig {
		return cliFlagConfig{flagCase: fc, flagSets: aliasFlagSets(catalog, target, a)}
	}
	eventFlags := cliFlagConfig{flagCase: fc}

	schemaOf := func(entry map[string]any) map[string]any {
		rawIn, ok := entry["input"].(map[string]any)
		if !ok {
			return nil
		}
		return acidcat.CLIInputSchema(rawIn, types)
	}
	capabilityEntry := func(id string) map[string]any {
		if e, ok := capabilities[id].(map[string]any); ok {
			return e
		}
		return map[string]any{}
	}
	withoutViewFlags := func(flags []string, hasViews bool) []string {
		if !hasViews {
			return flags
		}
		out := make([]string, 0, len(flags))
		for _, flag := range flags {
			if flag != "--json" && flag != "--view" {
				out = append(out, flag)
			}
		}
		return out
	}
	commandValueFlags := func(prefix []string) []string {
		if len(prefix) == 0 {
			return nil
		}
		first := prefix[0]
		if isGeneric(first, aliasRes.generic.call) || isGeneric(first, aliasRes.generic.list) {
			return nil
		}
		if isGeneric(first, aliasRes.generic.watch) {
			if len(prefix) < 2 {
				return nil
			}
			ev, _ := events[prefix[1]].(map[string]any)
			return valueFlagsOf(aliasEvent, schemaOf(ev), eventFlags)
		}
		var best *commandEntry
		for i := range commands {
			cmd := &commands[i]
			if len(cmd.path) <= len(prefix) && sliceStartsWith(prefix, cmd.path) {
				if best == nil || len(cmd.path) > len(best.path) {
					best = cmd
				}
			}
		}
		if best != nil {
			entry := capabilityEntry(best.id)
			_, hasViews := entry["views"]
			return withoutViewFlags(valueFlagsOf(aliasCapability, schemaOf(entry), cmdFlags(best.id)), hasViews)
		}
		matchedAlias, _, _ := aliasOfArgs(prefix, aliasRes.aliases, paths)
		if matchedAlias == nil && aliasRes.defaultAlias != nil && strings.HasPrefix(first, "--") && !slices.Contains(facts.ProgramFlags, first) {
			isFlagAlias := false
			for i := range aliasRes.aliases {
				if aliasRes.aliases[i].name == first {
					isFlagAlias = true
					break
				}
			}
			if !isFlagAlias {
				matchedAlias = aliasRes.defaultAlias
			}
		}
		if matchedAlias != nil {
			hasViews := false
			if matchedAlias.kind == aliasCapability {
				_, hasViews = capabilityEntry(matchedAlias.id)["views"]
			}
			return withoutViewFlags(valueFlagsOf(matchedAlias.kind, aliasInputSchema(catalog, matchedAlias), aliasFlags(matchedAlias)), hasViews)
		}
		return nil
	}

	var form OutputForm
	var restArgs []string
	explicitJSON := false
	if options.Output == nil {
		form = OutputFormJSON
		restArgs = append([]string(nil), programArguments(args)...)
	} else {
		autoFn := func() OutputForm {
			if options.AutoForm != nil {
				return *options.AutoForm
			}
			return OutputFormJSON
		}
		chosenForm, chosenArgs, chosenExplicitJSON, errCode, errMsg := options.Output.decideWith(args, autoFn, commandValueFlags)
		if errMsg != "" {
			ioCfg.Stderr(errMsg)
			return errCode, ""
		}
		form = chosenForm
		restArgs = chosenArgs
		explicitJSON = chosenExplicitJSON
	}

	useColor := options.Color != nil && *options.Color
	usePretty := options.Pretty != nil && *options.Pretty
	declared := objectAt(objectAt(catalog, "targets"), target)
	cliOptions := objectAt(objectAt(declared, "options"), "cli")
	p := &printer{
		preferences: objectAt(cliOptions, "preferredViews"),
		choice:      viewChoice{json: explicitJSON},
		form:        form,
		catalog:     catalog,
		formats:     formats,
		ui:          NewCLIUI(useColor),
		pretty:      usePretty,
	}
	usageOf := func(id string) string {
		return capabilityUsage(options.Name, id, schemaOf(capabilityEntry(id)), cmdFlags(id), aliasRes.invocation(aliasCapability, id))
	}
	aliasUsageOf := func(a *aliasEntry) string {
		return aliasUsage(options.Name, a, aliasInputSchema(catalog, a), aliasFlags(a))
	}
	aliasSynopsisOf := func(a *aliasEntry) string {
		return aliasSynopsis(options.Name, a, aliasInputSchema(catalog, a), aliasFlags(a))
	}
	aliasUsages := func(kind aliasKind, id string) []string {
		var out []string
		for i := range aliasRes.aliases {
			a := &aliasRes.aliases[i]
			if a.kind == kind && a.id == id {
				out = append(out, aliasUsageOf(a))
			}
		}
		return out
	}

	run := func() (int, *usageError) {
		effectiveArgs := argsWithDefaultAlias(restArgs, aliasRes.defaultAlias, aliasRes.aliases)
		if len(effectiveArgs) == 0 || effectiveArgs[0] == "--help" || effectiveArgs[0] == "-h" {
			desc := options.Description
			if desc == "" {
				desc = app.Description()
			}
			if desc == "" {
				desc = options.Name
			}
			lines := []string{
				desc,
				"",
				fmt.Sprintf("Usage: %s <command> [flags]", options.Name),
				"",
				"Commands:",
			}
			for _, cmd := range commands {
				lines = append(lines, "  "+strings.Join(cmd.path, " "))
			}
			if generic := aliasRes.generic.helpLines(len(eventIDs) > 0); len(generic) > 0 {
				lines = append(lines, "", "Generic commands:")
				lines = append(lines, generic...)
			}
			if len(aliasRes.aliases) > 0 {
				lines = append(lines, "", "Aliases:")
				for i := range aliasRes.aliases {
					s := aliasSynopsisOf(&aliasRes.aliases[i])
					lines = append(lines, "  "+strings.TrimPrefix(s, options.Name+" "))
				}
			}
			if options.Output != nil {
				outLines := options.Output.HelpLines()
				if len(outLines) > 0 {
					lines = append(lines, "", "Output:")
					for _, l := range outLines {
						lines = append(lines, "  "+l)
					}
				}
			}
			ioCfg.Stdout(strings.Join(lines, "\n"))
			return ExitValue, nil
		}

		first := effectiveArgs[0]
		if first == "--version" || first == "-v" {
			ioCfg.Stdout(options.Version)
			return ExitValue, nil
		}

		if isGeneric(first, aliasRes.generic.list) {
			availability, cf := provider.Capabilities(ioCfg.Ctx)
			if cf != nil {
				return p.callFailure(ioCfg, cf), nil
			}
			if ioCfg.Ctx.Err() != nil {
				return p.callFailure(ioCfg, acidcat.CancelledCallFailure()), nil
			}
			entries := make([]any, 0, len(capabilityIDs)+len(eventIDs))
			var capRows [][2]string
			var evRows [][2]string
			for _, id := range capabilityIDs {
				avail := availabilityOf(availability, id)
				entry := capabilityEntry(id)
				desc := descriptionOf(entry)
				descRow := desc
				if !avail.Available {
					descRow = fmt.Sprintf("%s (unavailable: %s)", desc, avail.Reason)
				}
				capRows = append(capRows, [2]string{strings.ReplaceAll(id, ".", " "), descRow})
				item := map[string]any{
					"kind":        "capability",
					"id":          id,
					"description": entry["description"],
					"available":   avail.Available,
					"usage":       usageOf(id),
				}
				if !avail.Available {
					item["reason"] = avail.Reason
				}
				if kind := p.outputKind(id); kind.Kind == OutputKindDocument {
					item["mediaType"] = kind.MediaType
				}
				if views, exists := entry["views"]; exists {
					item["views"] = views
				}
				if order, exists := p.preferences[id]; exists {
					item["preferredViews"] = order
				}
				if usages := aliasUsages(aliasCapability, id); len(usages) > 0 {
					item["aliases"] = usages
				}
				entries = append(entries, item)
			}
			for _, id := range eventIDs {
				ev, _ := events[id].(map[string]any)
				evRows = append(evRows, [2]string{aliasRes.invocation(aliasEvent, id), descriptionOf(ev)})
				usages := aliasUsages(aliasEvent, id)
				item := map[string]any{
					"kind":        "event",
					"id":          id,
					"description": ev["description"],
				}
				if watch := aliasRes.generic.watch; watch != "" {
					item["usage"] = eventUsage(options.Name, watch, id, schemaOf(ev), fc)
				} else {
					item["usage"] = usages[0]
				}
				if len(usages) > 0 {
					item["aliases"] = usages
				}
				entries = append(entries, item)
			}
			if p.form == OutputFormHuman {
				ioCfg.Stdout(humanList(capRows, evRows))
			} else {
				ioCfg.Stdout(p.json(entries))
			}
			return ExitValue, nil
		}

		if isGeneric(first, aliasRes.generic.call) {
			if len(effectiveArgs) < 2 {
				return 0, newUsageError("Give the id of a capability.", ExitInvalidInput)
			}
			id := effectiveArgs[1]
			if !slices.Contains(capabilityIDs, id) {
				cf := acidcat.NewCallFailure(acidcat.KindUnknownCapability, fmt.Sprintf("There is no capability %s.", id))
				return p.callFailure(ioCfg, cf), nil
			}
			inputArgs, cf := p.viewArgs(capabilityEntry(id), effectiveArgs[2:], nil)
			if cf != nil {
				return p.callFailure(ioCfg, cf), nil
			}
			var givenArg *string
			if len(inputArgs) > 0 {
				s := inputArgs[0]
				givenArg = &s
			}
			text, uErr := jsonText(givenArg, ioCfg)
			if uErr != nil {
				return 0, uErr
			}
			var input any
			if err := json.Unmarshal([]byte(text), &input); err != nil {
				var cf *acidcat.CallFailure
				if ioCfg.Ctx.Err() != nil {
					cf = acidcat.CancelledCallFailure()
				} else {
					cf = invalidJSONFailure(ioCfg.Ctx, provider, id)
				}
				return p.callFailure(ioCfg, cf), nil
			}
			outcome := invokePages(ioCfg.Ctx, provider, catalog, id, input)
			return p.outcome(ioCfg, id, outcome), nil
		}

		if isGeneric(first, aliasRes.generic.watch) {
			return runWatch(provider, p, catalog, types, options.Name, first, effectiveArgs[1:], ioCfg, uploadAttachment, fc)
		}

		aliasMatch, aliasWords, unknownCmd := aliasOfArgs(effectiveArgs, aliasRes.aliases, paths)
		if len(unknownCmd) > 0 {
			return 0, newUsageError(fmt.Sprintf("There is no command %s.", strings.Join(unknownCmd, " ")), ExitUnknownCapability)
		}
		if aliasMatch != nil {
			rest := effectiveArgs[aliasWords:]
			if aliasMatch.kind == aliasCapability && !isHelp(rest) {
				var cf *acidcat.CallFailure
				entry := capabilityEntry(aliasMatch.id)
				_, hasViews := entry["views"]
				rest, cf = p.viewArgs(entry, rest, withoutViewFlags(valueFlagsOf(aliasCapability, aliasInputSchema(catalog, aliasMatch), aliasFlags(aliasMatch)), hasViews))
				if cf != nil {
					return p.callFailure(ioCfg, cf), nil
				}
			}
			return runAlias(provider, p, catalog, target, aliasMatch, options.Name, rest, ioCfg, uploadAttachment, fc)
		}

		var matched *commandEntry
		for i := range commands {
			cmd := &commands[i]
			if len(cmd.path) <= len(effectiveArgs) && sliceStartsWith(effectiveArgs, cmd.path) {
				if matched == nil || len(cmd.path) > len(matched.path) {
					matched = cmd
				}
			}
		}
		if matched == nil {
			for length := len(effectiveArgs); length >= 1; length-- {
				prefix := effectiveArgs[:length]
				rest := effectiveArgs[length:]
				list := commandList(prefix, func(yield func([]string, string)) {
					for _, cmd := range commands {
						yield(cmd.path, usageOf(cmd.id))
					}
				})
				if list != "" {
					if isHelp(rest) {
						ioCfg.Stdout(list)
						return ExitValue, nil
					}
					return 0, newUsageError(list, ExitUnknownCapability)
				}
			}
			var words []string
			for _, arg := range effectiveArgs {
				if !strings.HasPrefix(arg, "-") {
					words = append(words, arg)
				}
			}
			return 0, newUsageError(fmt.Sprintf("There is no command %s.", strings.Join(words, " ")), ExitUnknownCapability)
		}

		entry := capabilityEntry(matched.id)
		capSchema := schemaOf(entry)
		schema := capSchema
		if schema == nil {
			schema = map[string]any{"type": "object"}
		}
		capFlags := cmdFlags(matched.id)
		flags := effectiveArgs[len(matched.path):]
		if isHelp(flags) {
			ioCfg.Stdout(helpText(capabilitySynopsis(options.Name, matched.id, capSchema, capFlags, aliasRes.invocation(aliasCapability, matched.id)), descriptionOf(entry), capSchema, false, nil, capFlags))
			return ExitValue, nil
		}
		_, hasViews := entry["views"]
		flags, cf := p.viewArgs(entry, flags, withoutViewFlags(valueFlagsOf(aliasCapability, schema, capFlags), hasViews))
		if cf != nil {
			return p.callFailure(ioCfg, cf), nil
		}
		flags, normErr := normalizeFlagArgs(flags, schema, false, capFlags)
		if normErr != nil {
			return 0, normErr
		}
		inputObj, uErr := parseFlags(flags, schema, capFlags, ioCfg, matched.id, uploadAttachment)
		if uErr != nil {
			return 0, uErr
		}
		outcome := invokePages(ioCfg.Ctx, provider, catalog, matched.id, inputObj)
		return p.outcome(ioCfg, matched.id, outcome), nil
	}

	code, uErr := run()
	if uErr != nil {
		ioCfg.Stderr(uErr.message)
		return uErr.code, ""
	}
	return code, ""
}

func invokePages(ctx context.Context, provider acidcat.Provider, catalog map[string]any, id string, input any) acidcat.Outcome {
	types := defsMap(catalog)
	capabilities := objectAt(catalog, "capabilities")
	capEntry, _ := capabilities[id].(map[string]any)
	inSchema, _ := capEntry["input"].(map[string]any)
	outSchema, _ := capEntry["output"].(map[string]any)
	pg := PagesOf(inSchema, outSchema, types)
	if pg == nil {
		return provider.Invoke(ctx, id, input)
	}
	request := FirstPage(*pg, input)
	var gathered []any
	negative := false
	for {
		outcome := provider.Invoke(ctx, id, request)
		if outcome.Kind != acidcat.OutcomeValue {
			return outcome
		}
		negative = negative || outcome.Negative
		step := AfterPage(*pg, input, gathered, outcome.Value)
		if step.Done {
			return acidcat.Outcome{Kind: acidcat.OutcomeValue, Value: step.Last, Negative: negative}
		}
		request = step.NextInput
		gathered = step.Gathered
	}
}

func standardInputText(ioCfg *CLIIO) (string, *usageError) {
	notText := func() *usageError {
		return newUsageError(facts.StandardInputNotTextMessage, ExitInvalidInput)
	}
	if ioCfg.Stdin == nil {
		return "", notText()
	}
	data, err := ioCfg.Stdin()
	if err != nil || !utf8.Valid(data) {
		return "", notText()
	}
	return string(data), nil
}

func jsonText(given *string, ioCfg *CLIIO) (string, *usageError) {
	if given == nil {
		return "{}", nil
	}
	if *given == fromStandardInput {
		return standardInputText(ioCfg)
	}
	return *given, nil
}

func availabilityOf(served []acidcat.CapabilityAvailability, id string) acidcat.Availability {
	for _, entry := range served {
		if entry.ID == id {
			return entry.Availability
		}
	}
	return acidcat.Unavailable(facts.MissingCapabilityMessage)
}

func invalidJSONFailure(ctx context.Context, provider acidcat.Provider, id string) *acidcat.CallFailure {
	served, cf := provider.Capabilities(ctx)
	if cf != nil {
		return cf
	}
	avail := availabilityOf(served, id)
	if !avail.Available {
		return acidcat.NewCallFailure(acidcat.KindUnavailable, avail.Reason)
	}
	return acidcat.NewCallFailure(acidcat.KindInvalidInput, "The input is not JSON.")
}

func runAlias(
	provider acidcat.Provider,
	p *printer,
	catalog map[string]any,
	target string,
	alias *aliasEntry,
	program string,
	args []string,
	ioCfg *CLIIO,
	upload attachmentUploader,
	fc flagCase,
) (int, *usageError) {
	entries := objectAt(catalog, alias.kind.catalogMember())
	entry, _ := entries[alias.id].(map[string]any)
	schema := aliasInputSchema(catalog, alias)
	cfg := cliFlagConfig{flagCase: fc, flagSets: aliasFlagSets(catalog, target, alias)}
	if isHelp(args) {
		s := aliasSynopsis(program, alias, schema, cfg)
		ioCfg.Stdout(helpText(s, descriptionOf(entry), schema, alias.kind == aliasEvent, alias.arguments, cfg))
		return ExitValue, nil
	}
	if schema == nil {
		schema = noFlagsSchema()
	}
	isEvent := alias.kind == aliasEvent
	spellingArgs, normErr := normalizeFlagArgs(args, schema, isEvent, cfg)
	if normErr != nil {
		return 0, normErr
	}
	normalizedArgs, uErr := flagsAndValues(alias.kind, alias.arguments, schema, cfg, spellingArgs)
	if uErr != nil {
		return 0, uErr
	}
	var res resumeParsed
	if isEvent {
		var rErr *usageError
		res, rErr = parseResumeFlags(normalizedArgs)
		if rErr != nil {
			return 0, rErr
		}
	} else {
		res = resumeParsed{flags: normalizedArgs}
	}

	var input any
	if _, hasProps := schema["properties"]; hasProps {
		merged := map[string]any{}
		for k, v := range alias.fixedInput {
			merged[k] = acidcat.DeepCopy(v)
		}
		capID := ""
		if !isEvent {
			capID = alias.id
		}
		parsed, pErr := parseFlags(res.flags, schema, cfg, ioCfg, capID, upload)
		if pErr != nil {
			return 0, pErr
		}
		for k, v := range parsed {
			merged[k] = v
		}
		input = merged
	} else {
		if len(res.flags) > 1 {
			return 0, newUsageError(fmt.Sprintf("Unexpected argument %s.", res.flags[1]), ExitInvalidInput)
		}
		var firstArg *string
		if len(res.flags) == 1 {
			s := res.flags[0]
			firstArg = &s
		}
		text, tErr := jsonText(firstArg, ioCfg)
		if tErr != nil {
			return 0, tErr
		}
		if err := json.Unmarshal([]byte(text), &input); err != nil {
			var cf *acidcat.CallFailure
			if isEvent {
				cf = acidcat.NewCallFailure(acidcat.KindInvalidInput, "The input is not JSON.")
			} else if ioCfg.Ctx.Err() != nil {
				cf = acidcat.CancelledCallFailure()
			} else {
				cf = invalidJSONFailure(ioCfg.Ctx, provider, alias.id)
			}
			return p.callFailure(ioCfg, cf), nil
		}
	}

	if alias.kind == aliasCapability {
		outcome := invokePages(ioCfg.Ctx, provider, catalog, alias.id, input)
		return p.outcome(ioCfg, alias.id, outcome), nil
	}
	return followEvent(provider, p, alias.id, input, res.cursor, res.maxAgeMs, ioCfg), nil
}

func runWatch(
	provider acidcat.Provider,
	p *printer,
	catalog map[string]any,
	types map[string]map[string]any,
	program string,
	watch string,
	args []string,
	ioCfg *CLIIO,
	upload attachmentUploader,
	fc flagCase,
) (int, *usageError) {
	if len(args) == 0 {
		return 0, newUsageError("Give the id of an event.", ExitInvalidInput)
	}
	id := args[0]
	rest := args[1:]
	events := objectAt(catalog, "events")
	event, exists := events[id].(map[string]any)
	if !exists {
		return followEvent(provider, p, id, map[string]any{}, "", nil, ioCfg), nil
	}
	rawIn, hasIn := event["input"].(map[string]any)
	var schema map[string]any
	if hasIn {
		schema = acidcat.CLIInputSchema(rawIn, types)
	} else {
		schema = acidcat.CLIInputSchema(map[string]any{"type": "object"}, types)
	}
	cfg := cliFlagConfig{flagCase: fc}
	if isHelp(rest) {
		var usageSchema map[string]any
		if hasIn {
			usageSchema = schema
		}
		s := eventSynopsis(program, watch, id, usageSchema, fc)
		ioCfg.Stdout(helpText(s, descriptionOf(event), usageSchema, true, nil, cfg))
		return ExitValue, nil
	}
	spellingArgs, normErr := normalizeFlagArgs(rest, schema, true, cfg)
	if normErr != nil {
		return 0, normErr
	}
	normalized, uErr := flagsAndValues(aliasEvent, nil, schema, cfg, spellingArgs)
	if uErr != nil {
		return 0, uErr
	}
	res, rErr := parseResumeFlags(normalized)
	if rErr != nil {
		return 0, rErr
	}
	var input any
	if _, hasProps := schema["properties"]; hasProps {
		parsed, pErr := parseFlags(res.flags, schema, cfg, ioCfg, "", upload)
		if pErr != nil {
			return 0, pErr
		}
		input = parsed
	} else {
		if len(res.flags) > 1 {
			return 0, newUsageError(fmt.Sprintf("Unexpected argument %s.", res.flags[1]), ExitInvalidInput)
		}
		var firstArg *string
		if len(res.flags) == 1 {
			s := res.flags[0]
			firstArg = &s
		}
		text, tErr := jsonText(firstArg, ioCfg)
		if tErr != nil {
			return 0, tErr
		}
		if err := json.Unmarshal([]byte(text), &input); err != nil {
			cf := acidcat.NewCallFailure(acidcat.KindInvalidInput, "The input is not JSON.")
			return p.callFailure(ioCfg, cf), nil
		}
	}
	return followEvent(provider, p, id, input, res.cursor, res.maxAgeMs, ioCfg), nil
}

func followEvent(
	provider acidcat.Provider,
	p *printer,
	id string,
	input any,
	cursor string,
	maxAgeMs *float64,
	ioCfg *CLIIO,
) int {
	opts := acidcat.SubscribeOptions{
		Cursor:   cursor,
		MaxAgeMs: maxAgeMs,
	}
	stream, cf := provider.Subscribe(ioCfg.Ctx, id, input, opts)
	if cf != nil {
		if ioCfg.Ctx.Err() != nil {
			return ExitCancelled
		}
		return p.callFailure(ioCfg, cf)
	}
	defer func() {
		stream.Cancel()
		<-stream.Ended()
	}()
	for {
		occ, ok, err := stream.Next(ioCfg.Ctx)
		if err != nil {
			if cf, isCF := err.(*acidcat.CallFailure); isCF {
				p.callFailure(ioCfg, cf)
			} else {
				p.callFailure(ioCfg, acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
			}
			return ExitInternal
		}
		if !ok {
			if ioCfg.Ctx.Err() != nil {
				return ExitCancelled
			}
			return ExitValue
		}
		p.occurrence(ioCfg, &occ)
	}
}

type printer struct {
	preferences map[string]any
	choice      viewChoice
	form        OutputForm
	catalog     map[string]any
	formats     *CLIFormats
	ui          *CLIUI
	pretty      bool
}

func (p *printer) json(v any) string {
	return marshalJSON(v, p.pretty)
}

func marshalJSON(v any, pretty bool) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if pretty {
		enc.SetIndent("", "  ")
	}
	if err := enc.Encode(v); err != nil {
		return ""
	}
	return strings.TrimSuffix(buf.String(), "\n")
}

func (p *printer) human(ioCfg *CLIIO, kind formattedKind, id string, value any) {
	text := p.formats.render(kind, id, value, p.ui)
	if text != "" {
		ioCfg.Stdout(text)
	}
}

func (p *printer) outputKind(id string) OutputKind {
	types := defsMap(p.catalog)
	capabilities := objectAt(p.catalog, "capabilities")
	capEntry, _ := capabilities[id].(map[string]any)
	outSchema, _ := capEntry["output"].(map[string]any)
	return OutputKindOf(outSchema, types)
}

func (p *printer) outcome(ioCfg *CLIIO, id string, outcome acidcat.Outcome) int {
	valueCode := ExitValue
	if outcome.Negative {
		valueCode = ExitFailure
	}
	entry := objectAt(objectAt(p.catalog, "capabilities"), id)
	if views, ok := entry["views"].(map[string]any); ok {
		order, _ := p.preferences[id].([]any)
		projecting := p.choice.name != "" || !p.choice.json && len(order) > 0
		if outcome.Kind == acidcat.OutcomeFailure && projecting {
			ioCfg.Stderr(p.json(outcome.Failure))
			return ExitFailure
		}
		if outcome.Kind == acidcat.OutcomeValue && (p.choice.json || projecting) {
			value, media, cf := p.choice.project(views, order, outcome.Value)
			if cf != nil {
				return p.callFailure(ioCfg, cf)
			}
			if media == "application/json" {
				ioCfg.Stdout(p.json(value))
			} else if text, ok := value.(string); ok {
				ioCfg.Write(text)
			} else {
				return p.callFailure(ioCfg, acidcat.NewCallFailure(acidcat.KindInternal, "The selected view is not text."))
			}
			return valueCode
		}
	}
	w := WrittenOf(outcome, p.outputKind(id))
	if w == WrittenNothing {
		return valueCode
	}
	if w == WrittenDocument && outcome.Kind == acidcat.OutcomeValue {
		if text, ok := outcome.Value.(string); ok {
			ioCfg.Write(text)
			return valueCode
		}
	}
	switch outcome.Kind {
	case acidcat.OutcomeValue:
		if p.form == OutputFormHuman {
			if outcome.Value != nil {
				p.human(ioCfg, formattedValue, id, outcome.Value)
			}
			return valueCode
		}
		ioCfg.Stdout(p.json(outcome.Value))
		return valueCode
	case acidcat.OutcomeFailure:
		if p.form == OutputFormHuman {
			p.human(ioCfg, formattedFailure, id, outcome.Failure)
			return ExitFailure
		}
		ioCfg.Stdout(p.json(outcome.Failure))
		return ExitFailure
	case acidcat.OutcomeCallFailure:
		return p.callFailure(ioCfg, outcome.CallFailure)
	default:
		return ExitInternal
	}
}

func (p *printer) callFailure(ioCfg *CLIIO, cf *acidcat.CallFailure) int {
	if cf == nil {
		return ExitInternal
	}
	if p.form == OutputFormHuman {
		ioCfg.Stderr(fmt.Sprintf("%s (%s): %s", p.ui.Error("error"), cf.Kind, cf.Message))
	} else {
		ioCfg.Stderr(marshalJSON(cf.ToJSON(), false))
	}
	switch cf.Kind {
	case acidcat.KindUnknownCapability:
		return ExitUnknownCapability
	case acidcat.KindInvalidInput:
		return ExitInvalidInput
	case acidcat.KindUnavailable:
		return ExitUnavailable
	case acidcat.KindInternal:
		return ExitInternal
	case acidcat.KindUnauthenticated:
		return ExitUnauthenticated
	case acidcat.KindForbidden:
		return ExitForbidden
	case acidcat.KindRateLimited:
		return ExitRateLimited
	case acidcat.KindCancelled:
		return ExitCancelled
	default:
		return ExitInternal
	}
}

func (p *printer) occurrence(ioCfg *CLIIO, occ *acidcat.Occurrence) {
	if p.form == OutputFormHuman {
		if occ.Truncated {
			ioCfg.Stdout("(some occurrences were lost)")
		}
		p.human(ioCfg, formattedPayload, occ.Name, occ.Data)
		return
	}
	ioCfg.Stdout(marshalJSON(occ.ToJSON(), false))
}

func humanList(capabilities, events [][2]string) string {
	section := func(title string, rows [][2]string) []string {
		tableRows := make([][]string, len(rows))
		for i, r := range rows {
			tableRows[i] = []string{r[0], r[1]}
		}
		out := []string{title}
		for _, line := range aligned(tableRows) {
			out = append(out, "  "+line)
		}
		return out
	}
	lines := section("Capabilities", capabilities)
	if len(events) > 0 {
		lines = append(lines, section("Events", events)...)
	}
	return strings.Join(lines, "\n")
}

func takenFlags(catalog map[string]any, target string, aliases []aliasEntry, fc flagCase) []FlagOwner {
	var taken []FlagOwner
	take := func(name, what string) {
		for _, existing := range taken {
			if existing.Name == name {
				return
			}
		}
		taken = append(taken, FlagOwner{Name: name, Description: what})
	}
	for _, rf := range facts.ReservedFlags {
		take(rf.Name, rf.Description)
	}
	for _, a := range aliases {
		if strings.HasPrefix(a.name, "--") {
			take(a.name, "the flag alias "+a.name)
		}
	}
	types := defsMap(catalog)
	for _, pair := range [][2]string{{"capabilities", "capability"}, {"events", "event"}} {
		entries := objectAt(catalog, pair[0])
		for _, id := range sortedKeys(entries) {
			entry, _ := entries[id].(map[string]any)
			rawIn, ok := entry["input"].(map[string]any)
			if !ok {
				continue
			}
			schema := acidcat.CLIInputSchema(rawIn, types)
			var sets cliFlagSets
			if pair[0] == "capabilities" {
				sets = flagSetsOf(catalog, target, id)
			}
			for _, flag := range inputFlagNames(schema, cliFlagConfig{flagCase: fc, flagSets: sets}) {
				take("--"+flag, fmt.Sprintf("a flag of the %s %s", pair[1], id))
			}
		}
	}
	return taken
}

func splitFlag(arg string) (name string, inline string, hasInline bool, ok bool) {
	flag, cut := strings.CutPrefix(arg, "--")
	if !cut {
		return "", "", false, false
	}
	if before, after, hasEq := strings.Cut(flag, "="); hasEq {
		return before, after, true, true
	}
	return flag, "", false, true
}

func resumeFlagWords() []string {
	words := make([]string, 0, len(facts.ResumeFlags))
	for _, f := range facts.ResumeFlags {
		if w, ok := strings.CutPrefix(f, "--"); ok {
			words = append(words, w)
		}
	}
	return words
}

type resumeParsed struct {
	flags    []string
	cursor   string
	maxAgeMs *float64
}

func parseResumeFlags(args []string) (resumeParsed, *usageError) {
	var out resumeParsed
	words := resumeFlagWords()
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, inline, hasInline, ok := splitFlag(arg)
		if !ok || !slices.Contains(words, name) {
			out.flags = append(out.flags, arg)
			continue
		}
		var text string
		if hasInline {
			text = inline
		} else if i+1 < len(args) {
			i++
			text = args[i]
		} else {
			return resumeParsed{}, newUsageError(fmt.Sprintf("The flag --%s needs a value.", name), ExitInvalidInput)
		}
		if name == "cursor" {
			out.cursor = text
		} else {
			valid := len(text) > 0
			for j := 0; j < len(text); j++ {
				if text[j] < '0' || text[j] > '9' {
					valid = false
					break
				}
			}
			val, err := strconv.ParseUint(text, 10, 64)
			if !valid || err != nil || val > 9007199254740991 {
				return resumeParsed{}, newUsageError("The flag --max-age-ms must be a whole number of milliseconds.", ExitInvalidInput)
			}
			v := float64(val)
			out.maxAgeMs = &v
		}
	}
	return out, nil
}

func objectAt(m map[string]any, key string) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	if sub, ok := m[key].(map[string]any); ok {
		return sub
	}
	return map[string]any{}
}

func defsMap(m map[string]any) map[string]map[string]any {
	out := map[string]map[string]any{}
	rawDefs := objectAt(m, "$defs")
	for k, v := range rawDefs {
		if sub, ok := v.(map[string]any); ok {
			out[k] = sub
		}
	}
	return out
}

func stringEnumOf(schema map[string]any) ([]string, bool) {
	raw, ok := schema["enum"].([]any)
	if !ok || len(raw) == 0 {
		return nil, false
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		s, ok := item.(string)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}

func repeatedItemsOf(property map[string]any, defs map[string]map[string]any) (map[string]any, bool) {
	if property["type"] != "array" {
		return nil, false
	}
	rawItems, ok := property["items"].(map[string]any)
	if !ok {
		return nil, false
	}
	items := acidcat.Resolve(rawItems, defs)
	_, isEnum := stringEnumOf(items)
	kind, _ := items["type"].(string)
	if isEnum || kind == "integer" || kind == "number" || kind == "string" {
		return acidcat.DeepCopyMap(items), true
	}
	return nil, false
}

func flagValuePlaceholder(property map[string]any) string {
	if vals, ok := stringEnumOf(property); ok {
		return strings.Join(vals, "|")
	}
	if acidcat.IsAttachmentSchema(property) {
		return "file"
	}
	kind, _ := property["type"].(string)
	switch kind {
	case "integer", "number", "string":
		return kind
	default:
		return "json"
	}
}

type flagCase string

const (
	flagCaseExact flagCase = "exact"
	flagCaseKebab flagCase = "kebab"
	flagCaseAny   flagCase = "any"
)

func parseFlagCase(raw any) (flagCase, bool) {
	if raw == nil {
		return flagCaseExact, true
	}
	s, ok := raw.(string)
	if !ok {
		return flagCaseExact, false
	}
	switch flagCase(s) {
	case flagCaseExact, flagCaseKebab, flagCaseAny:
		return flagCase(s), true
	default:
		return flagCaseExact, false
	}
}

func flagCaseOf(catalog map[string]any, target string) flagCase {
	declared := objectAt(objectAt(catalog, "targets"), target)
	cliOpts := objectAt(objectAt(declared, "options"), "cli")
	if fc, ok := parseFlagCase(cliOpts["flagCase"]); ok {
		return fc
	}
	return flagCaseExact
}

func kebabToCamel(kebab string) string {
	var out strings.Builder
	upperNext := false
	for i := 0; i < len(kebab); i++ {
		b := kebab[i]
		if b == '-' {
			upperNext = true
			continue
		}
		if upperNext {
			if b >= 'a' && b <= 'z' {
				out.WriteByte(b - 32)
			} else {
				out.WriteByte(b)
			}
			upperNext = false
		} else {
			out.WriteByte(b)
		}
	}
	return out.String()
}

func cliFlagName(property string, fc flagCase) string {
	if fc == flagCaseExact {
		return property
	}
	var out strings.Builder
	for i := 0; i < len(property); i++ {
		b := property[i]
		if b == '_' {
			out.WriteByte('-')
			continue
		}
		isUpper := b >= 'A' && b <= 'Z'
		if isUpper && i > 0 {
			prev := property[i-1]
			prevLowerOrDigit := (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9')
			prevUpper := prev >= 'A' && prev <= 'Z'
			nextLower := i+1 < len(property) && property[i+1] >= 'a' && property[i+1] <= 'z'
			if prevLowerOrDigit || (prevUpper && nextLower) {
				out.WriteByte('-')
			}
		}
		if isUpper {
			out.WriteByte(b + 32)
		} else {
			out.WriteByte(b)
		}
	}
	return out.String()
}

func cliFlagSpellings(property string, fc flagCase) []string {
	if fc == flagCaseExact {
		return []string{property}
	}
	canonical := cliFlagName(property, fc)
	if fc == flagCaseKebab {
		return []string{canonical}
	}
	spellings := []string{canonical}
	for _, candidate := range []string{kebabToCamel(canonical), strings.ReplaceAll(canonical, "-", "_"), property} {
		if !slices.Contains(spellings, candidate) {
			spellings = append(spellings, candidate)
		}
	}
	return spellings
}

func normalizeFlagArgs(args []string, schema map[string]any, isEvent bool, cfg cliFlagConfig) ([]string, *usageError) {
	if cfg.flagCase != flagCaseAny || schema == nil {
		return args, nil
	}
	props, ok := schema["properties"].(map[string]any)
	if !ok {
		return args, nil
	}
	defs := defsMap(schema)
	resolvedSets := resolveCLIFlagSets(schema, cfg)
	flagSetProps := flagSetPropSet(resolvedSets)
	_, hasFilterFields := InputFilterFields(schema)
	if flagSetProps[whereFlag] {
		hasFilterFields = false
	}
	type spellingInfo struct {
		canonical  string
		takesValue bool
		repeated   bool
	}
	bySpelling := map[string]spellingInfo{}
	valueFlags := map[string]bool{}
	if isEvent {
		for _, rf := range facts.ResumeFlags {
			valueFlags[rf] = true
		}
	}
	register := func(canonical string, spellings []string, takesValue, repeated bool) {
		for _, spelling := range spellings {
			bySpelling[spelling] = spellingInfo{canonical: canonical, takesValue: takesValue, repeated: repeated}
			if takesValue {
				valueFlags["--"+spelling] = true
			}
		}
	}
	for prop := range props {
		if flagSetProps[prop] {
			continue
		}
		declared, _ := props[prop].(map[string]any)
		resolved := acidcat.Resolve(declared, defs)
		takesValue := resolved["type"] != "boolean"
		_, isRepeatedItems := repeatedItemsOf(resolved, defs)
		repeated := isRepeatedItems || (prop == whereFlag && hasFilterFields)
		register(cliFlagName(prop, cfg.flagCase), cliFlagSpellings(prop, cfg.flagCase), takesValue, repeated)
	}
	for _, fs := range resolvedSets {
		for _, child := range fs.children {
			takesValue := child.resolved["type"] != "boolean"
			_, repeated := repeatedItemsOf(child.resolved, defs)
			register(child.flagName, cliFlagSpellings(child.flagName, cfg.flagCase), takesValue, repeated)
		}
	}
	seen := map[string]string{}
	out := make([]string, 0, len(args))
	consumeNext := false
	for _, arg := range args {
		if consumeNext {
			out = append(out, arg)
			consumeNext = false
			continue
		}
		if arg == "--" || !strings.HasPrefix(arg, "--") {
			out = append(out, arg)
			continue
		}
		given, inline, hasInline, _ := splitFlag(arg)
		info, exists := bySpelling[given]
		if !exists {
			out = append(out, arg)
			if !hasInline && valueFlags[arg] {
				consumeNext = true
			}
			continue
		}
		if !info.repeated {
			if first, used := seen[info.canonical]; used && first != given {
				return nil, newUsageError(template.Fill(facts.DuplicateFlagSpellingMessage, map[string]string{
					"flag":   info.canonical,
					"first":  first,
					"second": given,
				}), ExitInvalidInput)
			}
			seen[info.canonical] = given
		}
		if hasInline {
			out = append(out, "--"+info.canonical+"="+inline)
		} else {
			out = append(out, "--"+info.canonical)
			if info.takesValue {
				consumeNext = true
			}
		}
	}
	return out, nil
}

func checkCLIFlags(catalog map[string]any, target string) []string {
	declared, ok := objectAt(catalog, "targets")[target].(map[string]any)
	if !ok || !targetHasCLISurface(declared) {
		return nil
	}
	cliOpts := objectAt(objectAt(declared, "options"), "cli")
	fc, validFC := parseFlagCase(cliOpts["flagCase"])
	if !validFC {
		return []string{template.Fill(facts.BadFlagCaseMessage, map[string]string{"where": "target " + target})}
	}
	projected := acidcat.TargetCatalog(catalog, target)
	types, capabilities, events := defsMap(projected), objectAt(projected, "capabilities"), objectAt(projected, "events")
	resumeWords, where := resumeFlagWords(), "target "+target
	var errors []string
	validFlagSetsByID := validateTargetFlagSets(catalog, target, capabilities, types, fc, &errors)

	checkEntry := func(id string, entry map[string]any, isEvent, hasViews bool) {
		rawIn, ok := entry["input"].(map[string]any)
		if !ok {
			return
		}
		schema := acidcat.CLIInputSchema(rawIn, types)
		props, defs := objectAt(schema, "properties"), defsMap(schema)
		var entryFlagSets cliFlagSets
		if !isEvent {
			entryFlagSets = validFlagSetsByID[id]
		}
		seen := map[string]string{}
		seenSpelling := map[string]string{}
		recordFlag := func(flag string, spellings []string, qualified string) {
			prev, exists := seen[flag]
			if exists {
				errors = append(errors, template.Fill(facts.DuplicateFlagNameMessage, map[string]string{
					"id":     id,
					"first":  prev,
					"second": qualified,
					"flag":   flag,
				}))
			} else {
				seen[flag] = qualified
			}
			if fc == flagCaseAny {
				for _, spelling := range spellings {
					if other, used := seenSpelling[spelling]; used && other != prev {
						errors = append(errors, template.Fill(facts.DuplicateFlagNameMessage, map[string]string{
							"id":     id,
							"first":  other,
							"second": qualified,
							"flag":   spelling,
						}))
					} else if !used {
						seenSpelling[spelling] = qualified
					}
				}
			}
		}
		for _, prop := range sortedKeys(props) {
			if def, isFS := entryFlagSets[prop]; isFS {
				prefix := cliFlagName(prop, fc)
				childProps := objectAt(acidcat.Resolve(objectAt(props, prop), defs), "properties")
				for _, child := range sortedKeys(childProps) {
					qualified := prop + "." + child
					flag, valid := flagSetChildFlag(prefix, def.primary, child, fc)
					if !valid {
						errors = append(errors, template.Fill(facts.BadFlagNameMessage, map[string]string{"id": id, "property": qualified, "flag": flag}))
						continue
					}
					spellings := cliFlagSpellings(flag, fc)
					recordFlag(flag, spellings, qualified)
					if slices.ContainsFunc(spellings, func(s string) bool { return slices.Contains(facts.ProgramFlags, "--"+s) }) {
						errors = append(errors, fmt.Sprintf("%s: flag set %s.%s gives the CLI flag --%s, which is a reserved flag", where, id, qualified, flag))
					}
					if hasViews && slices.ContainsFunc(spellings, func(s string) bool { return s == "view" || s == "json" }) {
						errors = append(errors, fmt.Sprintf("%s: flag set %s.%s gives the CLI flag --%s, which collides with output view flags", where, id, qualified, flag))
					}
				}
				continue
			}
			if fc == flagCaseExact {
				recordFlag(prop, []string{prop}, prop)
				if isEvent && slices.Contains(resumeWords, prop) {
					errors = append(errors, template.Fill(facts.ResumePropertyMessage, map[string]string{
						"id":   id,
						"flag": prop,
					}))
				}
				continue
			}
			flag := cliFlagName(prop, fc)
			if !isWord(flag) {
				errors = append(errors, template.Fill(facts.BadFlagNameMessage, map[string]string{
					"id":       id,
					"property": prop,
					"flag":     flag,
				}))
				continue
			}
			spellings := cliFlagSpellings(prop, fc)
			recordFlag(flag, spellings, prop)
			if slices.ContainsFunc(spellings, func(s string) bool { return slices.Contains(facts.ProgramFlags, "--"+s) }) {
				errors = append(errors, fmt.Sprintf("target %s: the input property %s of %s gives the CLI flag --%s, which is a reserved flag", target, prop, id, flag))
			}
			if isEvent && slices.ContainsFunc(spellings, func(s string) bool { return slices.Contains(resumeWords, s) }) {
				errors = append(errors, template.Fill(facts.ResumePropertyMessage, map[string]string{
					"id":   id,
					"flag": prop,
				}))
			}
		}
	}
	for _, id := range sortedKeys(capabilities) {
		entry := objectAt(capabilities, id)
		_, hasViews := entry["views"]
		checkEntry(id, entry, false, hasViews)
	}
	for _, id := range sortedKeys(events) {
		checkEntry(id, objectAt(events, id), true, false)
	}
	return errors
}

type cliFlagEntry struct {
	token        string
	required     bool
	description  string
	hasDefault   bool
	defaultValue any
}

func cliFlagDescription(declared, resolved map[string]any) string {
	if s, ok := declared["description"].(string); ok && s != "" {
		return s
	}
	if s, ok := resolved["description"].(string); ok && s != "" {
		return s
	}
	return ""
}

func buildCLIFlagEntry(name, flagName string, declared map[string]any, defs map[string]map[string]any, isReq bool, allowFilter bool) cliFlagEntry {
	prop := acidcat.Resolve(declared, defs)
	var flag string
	isFilter := false
	if allowFilter && name == whereFlag {
		_, isFilter = FilterFieldsOf(declared, defs)
	}
	if isFilter {
		flag = fmt.Sprintf("--%s <filter>...", flagName)
	} else if items, ok := repeatedItemsOf(prop, defs); ok {
		itemPlaceholder := flagValuePlaceholder(items)
		if isCLIAttachmentSchema(items, defs) {
			itemPlaceholder = "file"
		}
		flag = fmt.Sprintf("--%s <%s>...", flagName, itemPlaceholder)
	} else if prop["type"] == "boolean" {
		flag = "--" + flagName
	} else if StandardInputOf(declared, defs) == StandardInputDocument {
		flag = fmt.Sprintf("--%s <document>", flagName)
	} else if isCLIAttachmentSchema(declared, defs) {
		flag = fmt.Sprintf("--%s <file>", flagName)
	} else {
		flag = fmt.Sprintf("--%s <%s>", flagName, flagValuePlaceholder(prop))
	}
	token := flag
	if !isReq {
		token = "[" + flag + "]"
	}
	defaultVal, hasDefault := declared["default"]
	if !hasDefault {
		defaultVal, hasDefault = prop["default"]
	}
	return cliFlagEntry{
		token:        token,
		required:     isReq,
		description:  cliFlagDescription(declared, prop),
		hasDefault:   hasDefault,
		defaultValue: defaultVal,
	}
}

func cliFlagEntries(input map[string]any, isEvent bool, cfg cliFlagConfig) []cliFlagEntry {
	type sortableEntry struct {
		flagName string
		sortKey  string
		entry    cliFlagEntry
	}
	var sortable []sortableEntry
	if input != nil {
		if props, ok := input["properties"].(map[string]any); ok {
			defs := defsMap(input)
			required := requiredSetOf(input)
			resolvedSets := resolveCLIFlagSets(input, cfg)
			flagSetProps := flagSetPropSet(resolvedSets)
			for prop := range props {
				if flagSetProps[prop] {
					continue
				}
				flagName := cliFlagName(prop, cfg.flagCase)
				declared := objectAt(props, prop)
				sortable = append(sortable, sortableEntry{
					flagName: flagName,
					sortKey:  prop,
					entry:    buildCLIFlagEntry(prop, flagName, declared, defs, required[prop], true),
				})
			}
			for _, fs := range resolvedSets {
				for _, child := range fs.children {
					sortable = append(sortable, sortableEntry{
						flagName: child.flagName,
						sortKey:  fs.property + "." + child.property,
						entry:    buildCLIFlagEntry(child.property, child.flagName, child.declared, defs, fs.required && child.required, false),
					})
				}
			}
		}
	}
	slices.SortFunc(sortable, func(a, b sortableEntry) int {
		return compareFlagOrder(a.entry.required, b.entry.required, a.flagName, b.flagName, a.sortKey, b.sortKey)
	})
	entries := make([]cliFlagEntry, 0, len(sortable)+2)
	for _, item := range sortable {
		entries = append(entries, item.entry)
	}
	if isEvent {
		for _, item := range facts.CLIResumeFlagDescriptions {
			valueType := "string"
			if item.Name == "max-age-ms" {
				valueType = "integer"
			}
			entries = append(entries, cliFlagEntry{
				token:       fmt.Sprintf("[--%s <%s>]", item.Name, valueType),
				required:    false,
				description: item.Description,
			})
		}
	}
	return entries
}

func cliFlags(input map[string]any, cfg cliFlagConfig) []string {
	entries := cliFlagEntries(input, false, cfg)
	flags := make([]string, len(entries))
	for i, entry := range entries {
		flags[i] = entry.token
	}
	return flags
}

func isHelp(args []string) bool {
	for _, arg := range args {
		if arg == "--help" || arg == "-h" {
			return true
		}
	}
	return false
}

func descriptionOf(entry map[string]any) string {
	s, _ := entry["description"].(string)
	return s
}

func canonicalDefault(v any) string {
	text, err := catalogpkg.CanonicalJSON(v)
	if err != nil {
		return marshalJSON(v, false)
	}
	return text
}

func formatHelpSection(header string, entries []cliFlagEntry) string {
	lines := make([]string, 0, 1+len(entries)*2)
	lines = append(lines, header)
	for _, entry := range entries {
		lines = append(lines, "  "+entry.token)
		if entry.description != "" && entry.hasDefault {
			lines = append(lines, fmt.Sprintf("      %s (default: %s)", entry.description, canonicalDefault(entry.defaultValue)))
		} else if entry.description != "" {
			lines = append(lines, "      "+entry.description)
		} else if entry.hasDefault {
			lines = append(lines, "      Default: "+canonicalDefault(entry.defaultValue))
		}
	}
	return strings.Join(lines, "\n")
}

func helpText(synopsis, desc string, input map[string]any, isEvent bool, positional []string, cfg cliFlagConfig) string {
	var flagSchema map[string]any
	if input != nil {
		if _, hasProps := input["properties"]; hasProps {
			flagSchema = acidcat.WithoutProperties(input, positional)
		}
	}
	argEntries := positionalEntries(input, positional, cfg.flagCase)
	resolvedSets := resolveCLIFlagSets(flagSchema, cfg)
	flagSetProps := make([]string, len(resolvedSets))
	for i, fs := range resolvedSets {
		flagSetProps[i] = fs.property
	}
	var topOnlySchema map[string]any
	if flagSchema != nil {
		topOnlySchema = acidcat.WithoutProperties(flagSchema, flagSetProps)
	}
	entries := cliFlagEntries(topOnlySchema, isEvent, cfg.withoutFlagSets())
	sections := []string{"Usage: " + synopsis, desc}
	if len(argEntries) > 0 {
		sections = append(sections, formatHelpSection("Arguments:", argEntries))
	}
	if len(entries) > 0 {
		sections = append(sections, formatHelpSection("Flags:", entries))
	}
	defs := defsMap(flagSchema)
	for _, fs := range resolvedSets {
		var reqFlags []string
		childEntries := make([]cliFlagEntry, len(fs.children))
		for i, child := range fs.children {
			if child.required {
				reqFlags = append(reqFlags, "--"+child.flagName)
			}
			childEntries[i] = buildCLIFlagEntry(child.property, child.flagName, child.declared, defs, fs.required && child.required, false)
		}
		heading := fs.label + ":"
		if !fs.required && len(reqFlags) > 0 {
			heading = fmt.Sprintf("%s (requires %s when set):", fs.label, strings.Join(reqFlags, ", "))
		}
		sections = append(sections, formatHelpSection(heading, childEntries))
	}
	if topOnlySchema != nil {
		if fl, ok := FilterList(topOnlySchema); ok {
			sections = append(sections, fl)
		}
	}
	return strings.Join(sections, "\n\n")
}

func capabilitySynopsis(program, id string, input map[string]any, cfg cliFlagConfig, jsonCommand string) string {
	if input != nil {
		if _, hasProps := input["properties"]; !hasProps {
			return fmt.Sprintf("%s %s '<json>'", program, jsonCommand)
		}
	}
	words := []string{program}
	words = append(words, strings.Split(id, ".")...)
	entries := cliFlagEntries(input, false, cfg)
	hasOptional := false
	for _, entry := range entries {
		if entry.required {
			words = append(words, entry.token)
		} else {
			hasOptional = true
		}
	}
	if hasOptional {
		words = append(words, "[flags]")
	}
	return strings.Join(words, " ")
}

func eventSynopsis(program, watch, id string, input map[string]any, fc flagCase) string {
	resume := "[--cursor <string>] [--max-age-ms <integer>]"
	if input != nil {
		if _, hasProps := input["properties"]; !hasProps {
			return fmt.Sprintf("%s %s %s '<json>' %s", program, watch, id, resume)
		}
	}
	words := []string{program, watch, id}
	for _, entry := range cliFlagEntries(input, true, cliFlagConfig{flagCase: fc}) {
		if entry.required {
			words = append(words, entry.token)
		}
	}
	words = append(words, "[flags]")
	return strings.Join(words, " ")
}

func commandList(prefix []string, iterate func(yield func([]string, string))) string {
	if len(prefix) == 0 {
		return ""
	}
	var lines []string
	iterate(func(path []string, u string) {
		if len(path) > len(prefix) && sliceStartsWith(path, prefix) {
			lines = append(lines, "  "+u)
		}
	})
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(append([]string{"Commands:"}, lines...), "\n")
}

func capabilityUsage(program, id string, input map[string]any, cfg cliFlagConfig, jsonCommand string) string {
	if input != nil {
		if _, hasProps := input["properties"]; !hasProps {
			return fmt.Sprintf("%s %s '<json>'", program, jsonCommand)
		}
	}
	words := []string{program}
	words = append(words, strings.Split(id, ".")...)
	if input != nil {
		words = append(words, cliFlags(input, cfg)...)
	}
	return strings.Join(words, " ")
}

func eventUsage(program, watch, id string, input map[string]any, fc flagCase) string {
	resume := "[--cursor <string>] [--max-age-ms <integer>]"
	if input != nil {
		if _, hasProps := input["properties"]; !hasProps {
			return fmt.Sprintf("%s %s %s '<json>' %s", program, watch, id, resume)
		}
	}
	words := []string{program, watch, id}
	if input != nil {
		words = append(words, cliFlags(input, cliFlagConfig{flagCase: fc})...)
	}
	words = append(words, resume)
	return strings.Join(words, " ")
}

func aliasInputSchema(catalog map[string]any, alias *aliasEntry) map[string]any {
	entries := objectAt(catalog, alias.kind.catalogMember())
	entry, ok := entries[alias.id].(map[string]any)
	if !ok {
		return nil
	}
	rawIn, ok := entry["input"].(map[string]any)
	if !ok {
		return nil
	}
	schema := acidcat.CLIInputSchema(rawIn, defsMap(catalog))
	return acidcat.WithoutProperties(schema, sortedKeys(alias.fixedInput))
}

func aliasFlagNames(catalog map[string]any, target string, alias *aliasEntry, fc flagCase) []string {
	var out []string
	if in := aliasInputSchema(catalog, alias); in != nil {
		out = append(out, inputFlagNames(in, cliFlagConfig{flagCase: fc, flagSets: aliasFlagSets(catalog, target, alias)})...)
	}
	if alias.kind == aliasEvent {
		out = append(out, resumeFlagWords()...)
	}
	return out
}

func argsWithDefaultAlias(args []string, defaultAlias *aliasEntry, aliases []aliasEntry) []string {
	if defaultAlias == nil {
		return append([]string(nil), args...)
	}
	if len(args) == 0 {
		return strings.Split(defaultAlias.name, " ")
	}
	head := args[0]
	flagOfProgram := slices.Contains(facts.ProgramFlags, head)
	if !flagOfProgram {
		for _, a := range aliases {
			if a.name == head {
				flagOfProgram = true
				break
			}
		}
	}
	if strings.HasPrefix(head, "--") && !flagOfProgram {
		return append(strings.Split(defaultAlias.name, " "), args...)
	}
	return append([]string(nil), args...)
}

func aliasOfArgs(args []string, aliases []aliasEntry, paths [][]string) (*aliasEntry, int, []string) {
	for _, p := range paths {
		if len(p) <= len(args) && sliceStartsWith(args, p) {
			return nil, 0, nil
		}
	}
	if len(args) == 0 {
		return nil, 0, nil
	}
	first := args[0]
	var twoWords *aliasEntry
	if len(args) >= 2 {
		name := first + " " + args[1]
		for i := range aliases {
			if aliases[i].name == name {
				twoWords = &aliases[i]
				break
			}
		}
	}
	matched := twoWords
	if matched == nil {
		for i := range aliases {
			if aliases[i].name == first {
				matched = &aliases[i]
				break
			}
		}
	}
	if matched == nil {
		return nil, 0, nil
	}
	words := strings.Split(matched.name, " ")
	var under [][]string
	for _, p := range paths {
		if len(p) > len(words) && sliceStartsWith(p, words) {
			under = append(under, p)
		}
	}
	var next string
	hasNext := len(args) > len(words)
	if hasNext {
		next = args[len(words)]
	}
	for _, p := range under {
		if hasNext && p[len(words)] == next {
			return nil, 0, nil
		}
	}
	isPrefix := len(under) > 0
	isGroup := false
	if twoWords == nil && len(matched.arguments) == 0 {
		groupPrefix := first + " "
		for _, other := range aliases {
			if strings.HasPrefix(other.name, groupPrefix) {
				isGroup = true
				break
			}
		}
	}
	if hasNext && (isPrefix || isGroup) && isWord(next) {
		return nil, 0, append(words, next)
	}
	return matched, len(words), nil
}

func noFlagsSchema() map[string]any {
	return map[string]any{
		"type":       "object",
		"properties": map[string]any{},
	}
}

func aliasUsage(program string, alias *aliasEntry, input map[string]any, cfg cliFlagConfig) string {
	words := []string{program, alias.name}
	if input != nil {
		if _, hasProps := input["properties"]; !hasProps {
			words = append(words, "'<json>'")
		} else {
			words = append(words, positionalUsage(input, alias.arguments, cfg.flagCase)...)
			words = append(words, cliFlags(acidcat.WithoutProperties(input, alias.arguments), cfg)...)
		}
	}
	if alias.kind == aliasEvent {
		words = append(words, "[--cursor <string>] [--max-age-ms <integer>]")
	}
	return strings.Join(words, " ")
}

func aliasSynopsis(program string, alias *aliasEntry, input map[string]any, cfg cliFlagConfig) string {
	words := []string{program, alias.name}
	if input != nil {
		if _, hasProps := input["properties"]; !hasProps {
			words = append(words, "'<json>'")
			if alias.kind == aliasEvent {
				words = append(words, "[--cursor <string>] [--max-age-ms <integer>]")
			}
			return strings.Join(words, " ")
		}
		words = append(words, positionalUsage(input, alias.arguments, cfg.flagCase)...)
	}
	var flagSchema map[string]any
	if input != nil {
		flagSchema = acidcat.WithoutProperties(input, alias.arguments)
	}
	entries := cliFlagEntries(flagSchema, alias.kind == aliasEvent, cfg)
	hasOptional := false
	for _, entry := range entries {
		if entry.required {
			words = append(words, entry.token)
		} else {
			hasOptional = true
		}
	}
	if hasOptional {
		words = append(words, "[flags]")
	}
	return strings.Join(words, " ")
}

func positionalEntries(input map[string]any, names []string, fc flagCase) []cliFlagEntry {
	if input == nil || len(names) == 0 {
		return nil
	}
	if _, hasProps := input["properties"]; !hasProps {
		return nil
	}
	props := objectAt(input, "properties")
	defs := defsMap(input)
	entries := make([]cliFlagEntry, 0, len(names))
	for _, name := range names {
		declared, _ := props[name].(map[string]any)
		prop := acidcat.Resolve(declared, defs)
		items, isRepeated := repeatedItemsOf(prop, defs)
		target := prop
		if isRepeated {
			target = items
		}
		label := cliFlagName(name, fc)
		if vals, ok := stringEnumOf(target); ok {
			label = strings.Join(vals, "|")
		}
		part := "<" + label + ">"
		if isRepeated {
			part += "..."
		}
		isReq := requiredContains(input, name)
		token := part
		if !isReq {
			token = "[" + part + "]"
		}
		defaultVal, hasDefault := declared["default"]
		if !hasDefault {
			defaultVal, hasDefault = prop["default"]
		}
		entries = append(entries, cliFlagEntry{
			token:        token,
			required:     isReq,
			description:  cliFlagDescription(declared, prop),
			hasDefault:   hasDefault,
			defaultValue: defaultVal,
		})
	}
	return entries
}

func positionalUsage(input map[string]any, names []string, fc flagCase) []string {
	entries := positionalEntries(input, names, fc)
	out := make([]string, len(entries))
	for i, entry := range entries {
		out[i] = entry.token
	}
	return out
}

func positionsOf(arguments []string, input map[string]any, fc flagCase) []position {
	props := objectAt(input, "properties")
	defs := defsMap(input)
	out := make([]position, len(arguments))
	for i, name := range arguments {
		declared, _ := props[name].(map[string]any)
		prop := acidcat.Resolve(declared, defs)
		_, isRepeated := repeatedItemsOf(prop, defs)
		out[i] = position{name: cliFlagName(name, fc), repeated: isRepeated}
	}
	return out
}

func valueFlagsOf(kind aliasKind, input map[string]any, cfg cliFlagConfig) []string {
	props := objectAt(input, "properties")
	defs := defsMap(input)
	resolvedSets := resolveCLIFlagSets(input, cfg)
	flagSetProps := flagSetPropSet(resolvedSets)
	var out []string
	for _, name := range sortedKeys(props) {
		if flagSetProps[name] {
			continue
		}
		declared, _ := props[name].(map[string]any)
		if acidcat.Resolve(declared, defs)["type"] != "boolean" {
			for _, spelling := range cliFlagSpellings(name, cfg.flagCase) {
				out = append(out, "--"+spelling)
			}
		}
	}
	for _, fs := range resolvedSets {
		for _, child := range fs.children {
			if child.resolved["type"] != "boolean" {
				for _, spelling := range cliFlagSpellings(child.flagName, cfg.flagCase) {
					out = append(out, "--"+spelling)
				}
			}
		}
	}
	if kind == aliasEvent {
		out = append(out, facts.ResumeFlags...)
	}
	return out
}

func flagsAndValues(kind aliasKind, arguments []string, schema map[string]any, cfg cliFlagConfig, args []string) ([]string, *usageError) {
	readsFlags := false
	if kind == aliasEvent {
		_, readsFlags = schema["properties"]
	} else {
		readsFlags = len(arguments) > 0
	}
	if !readsFlags {
		return append([]string(nil), args...), nil
	}
	res := readArguments(args, positionsOf(arguments, schema, cfg.flagCase), valueFlagsOf(kind, schema, cfg))
	if res.missingValue != "" {
		return nil, newUsageError(fmt.Sprintf("The flag %s needs a value.", res.missingValue), ExitInvalidInput)
	}
	return res.args, nil
}

type attachmentUploader func(capabilityID string, spec string) (string, *usageError)

func uploadCLIAttachment[C any](ioCfg *CLIIO, session *acidcat.Session[C], capabilityID string, spec string) (string, *usageError) {
	var (
		name      string
		mediaType string
		body      io.Reader
		size      *int64
		closer    io.Closer
	)
	if spec == fromStandardInput {
		if ioCfg.Stdin == nil {
			return "", newUsageError("Standard input is unavailable.", ExitInvalidInput)
		}
		data, err := ioCfg.Stdin()
		if err != nil {
			return "", newUsageError(fmt.Sprintf("Failed to read standard input: %v", err), ExitInvalidInput)
		}
		n := int64(len(data))
		name = "stdin"
		mediaType = facts.AttachmentDefaultMediaType
		body = bytes.NewReader(data)
		size = &n
	} else {
		info, err := os.Stat(spec)
		if err != nil {
			return "", newUsageError(fmt.Sprintf("Attachment file not found: %s.", spec), ExitInvalidInput)
		}
		if !info.Mode().IsRegular() {
			return "", newUsageError(fmt.Sprintf("Attachment path is not a file: %s.", spec), ExitInvalidInput)
		}
		file, err := os.Open(spec)
		if err != nil {
			return "", newUsageError(fmt.Sprintf("Attachment file cannot be opened: %s.", spec), ExitInvalidInput)
		}
		closer = file
		n := info.Size()
		name = acidcat.SanitizeAttachmentName(filepath.Base(spec))
		mediaType = acidcat.MediaTypeForExtension(name)
		body = file
		size = &n
	}
	if closer != nil {
		defer closer.Close()
	}

	var forwarded acidcat.AttachmentStore
	if capabilityID != "" {
		forwarded = session.ForwardedAttachmentStore(capabilityID)
	}
	if forwarded != nil {
		meta, err := forwarded.Put(ioCfg.Ctx, acidcat.StorePutInput{
			Owner:     session.AttachmentOwner(),
			Retained:  false,
			Name:      name,
			MediaType: mediaType,
			Body:      body,
			Size:      size,
		})
		if err != nil {
			return "", newUsageError(err.Error(), ExitInvalidInput)
		}
		return meta.Handle, nil
	}
	meta, err := session.Attachments().Put(ioCfg.Ctx, acidcat.AttachmentPutInput{
		Name:      name,
		MediaType: mediaType,
		Body:      body,
		Size:      size,
	})
	if err != nil {
		return "", newUsageError(err.Error(), ExitInvalidInput)
	}
	return meta.Handle, nil
}

func parseFlags(args []string, schema map[string]any, cfg cliFlagConfig, ioCfg *CLIIO, capabilityID string, upload attachmentUploader) (map[string]any, *usageError) {
	props := objectAt(schema, "properties")
	defs := defsMap(schema)
	resolvedSets := resolveCLIFlagSets(schema, cfg)
	flagSetProps := flagSetPropSet(resolvedSets)
	type flagTarget struct {
		flagSet  string
		name     string
		declared map[string]any
		resolved map[string]any
	}
	targetByFlag := make(map[string]flagTarget, len(props))
	for prop := range props {
		if flagSetProps[prop] {
			continue
		}
		declared := objectAt(props, prop)
		targetByFlag[cliFlagName(prop, cfg.flagCase)] = flagTarget{
			name:     prop,
			declared: declared,
			resolved: acidcat.Resolve(declared, defs),
		}
	}
	for _, fs := range resolvedSets {
		for _, child := range fs.children {
			targetByFlag[child.flagName] = flagTarget{
				flagSet:  fs.property,
				name:     child.property,
				declared: child.declared,
				resolved: child.resolved,
			}
		}
	}

	input := map[string]any{}
	flagSetValues := map[string]map[string]any{}
	flagSetProvided := map[string]map[string]bool{}
	valueMap := func(fs string) map[string]any {
		if fs == "" {
			return input
		}
		if flagSetValues[fs] == nil {
			flagSetValues[fs] = map[string]any{}
		}
		return flagSetValues[fs]
	}
	type stdinProp struct {
		flagSet  string
		name     string
		flagName string
		prop     map[string]any
	}
	var fromStdin *stdinProp
	stdinAttachmentUsed := false
	type pendingAttachment struct {
		name     string
		repeated bool
		spec     string
		specs    []string
	}
	var pendingAttachments []pendingAttachment
	type repeatedGroup struct {
		flagSet  string
		name     string
		flagName string
		items    map[string]any
		values   []string
	}
	var repeated []repeatedGroup
	filterFields, hasFilterFields := InputFilterFields(schema)
	if flagSetProps[whereFlag] {
		hasFilterFields = false
		filterFields = nil
	}
	var filterTexts []string

	for i := 0; i < len(args); i++ {
		arg := args[i]
		flagName, inline, hasInline, ok := splitFlag(arg)
		if !ok {
			return nil, newUsageError(fmt.Sprintf("Unexpected argument %s.", arg), ExitInvalidInput)
		}
		target, exists := targetByFlag[flagName]
		if !exists {
			return nil, newUsageError(fmt.Sprintf("Unknown flag --%s.", flagName), ExitInvalidInput)
		}
		declared := target.declared
		prop := target.resolved
		name := target.name
		if target.flagSet != "" {
			if flagSetProvided[target.flagSet] == nil {
				flagSetProvided[target.flagSet] = map[string]bool{}
			}
			flagSetProvided[target.flagSet][name] = true
		}
		if prop["type"] == "boolean" {
			val := true
			if hasInline {
				val = inline == "true"
			}
			valueMap(target.flagSet)[name] = val
			continue
		}
		var text string
		if hasInline {
			text = inline
		} else if i+1 < len(args) {
			i++
			text = args[i]
		} else {
			return nil, newUsageError(fmt.Sprintf("The flag --%s needs a value.", flagName), ExitInvalidInput)
		}
		if target.flagSet == "" && name == whereFlag && hasFilterFields {
			filterTexts = append(filterTexts, text)
			continue
		}
		if target.flagSet == "" && acidcat.IsAttachmentSchema(prop) {
			if text == fromStandardInput {
				if fromStdin != nil || stdinAttachmentUsed {
					return nil, newUsageError(facts.TwoStandardInputsMessage, ExitInvalidInput)
				}
				stdinAttachmentUsed = true
			}
			updated := false
			for j := range pendingAttachments {
				if pendingAttachments[j].name == name && !pendingAttachments[j].repeated {
					pendingAttachments[j].spec = text
					updated = true
					break
				}
			}
			if !updated {
				pendingAttachments = append(pendingAttachments, pendingAttachment{name: name, spec: text})
			}
			delete(input, name)
			continue
		}
		if text == fromStandardInput && StandardInputOf(declared, defs) != StandardInputNone {
			if fromStdin != nil || stdinAttachmentUsed {
				return nil, newUsageError(facts.TwoStandardInputsMessage, ExitInvalidInput)
			}
			fromStdin = &stdinProp{flagSet: target.flagSet, name: name, flagName: flagName, prop: prop}
			delete(valueMap(target.flagSet), name)
			continue
		}
		items, isRepeated := repeatedItemsOf(prop, defs)
		if !isRepeated {
			val, vErr := valueOf(flagName, text, prop)
			if vErr != nil {
				return nil, vErr
			}
			valueMap(target.flagSet)[name] = val
		} else if target.flagSet == "" && acidcat.IsAttachmentSchema(items) {
			if text == fromStandardInput {
				if fromStdin != nil || stdinAttachmentUsed {
					return nil, newUsageError(facts.TwoStandardInputsMessage, ExitInvalidInput)
				}
				stdinAttachmentUsed = true
			}
			found := false
			for j := range pendingAttachments {
				if pendingAttachments[j].name == name && pendingAttachments[j].repeated {
					pendingAttachments[j].specs = append(pendingAttachments[j].specs, text)
					found = true
					break
				}
			}
			if !found {
				pendingAttachments = append(pendingAttachments, pendingAttachment{
					name:     name,
					repeated: true,
					specs:    []string{text},
				})
			}
		} else {
			found := false
			for j := range repeated {
				if repeated[j].flagSet == target.flagSet && repeated[j].name == name {
					repeated[j].values = append(repeated[j].values, text)
					found = true
					break
				}
			}
			if !found {
				repeated = append(repeated, repeatedGroup{
					flagSet:  target.flagSet,
					name:     name,
					flagName: flagName,
					items:    items,
					values:   []string{text},
				})
			}
		}
	}

	for _, group := range repeated {
		var val any
		usedJSON := false
		if len(group.values) == 1 {
			var parsed any
			if err := json.Unmarshal([]byte(group.values[0]), &parsed); err == nil {
				if arr, ok := parsed.([]any); ok {
					val = arr
					usedJSON = true
				}
			}
		}
		if !usedJSON {
			arr := make([]any, len(group.values))
			for i, raw := range group.values {
				v, vErr := valueOf(group.flagName, raw, group.items)
				if vErr != nil {
					return nil, vErr
				}
				arr[i] = v
			}
			val = arr
		}
		valueMap(group.flagSet)[group.name] = val
	}

	if hasFilterFields && len(filterTexts) > 0 {
		parsed, fErr := ParseFilters(filterFields, filterTexts)
		if fErr != nil {
			return nil, fErr
		}
		input[whereFlag] = parsed
	}

	if fromStdin != nil {
		if _, overwritten := valueMap(fromStdin.flagSet)[fromStdin.name]; overwritten {
			fromStdin = nil
		}
	}

	hasPendingAttachment := func(name string) bool {
		for _, p := range pendingAttachments {
			if p.name == name {
				return true
			}
		}
		return false
	}

	if reqArr, ok := schema["required"].([]any); ok {
		for _, r := range reqArr {
			name, ok := r.(string)
			if !ok || flagSetProps[name] {
				continue
			}
			_, present := input[name]
			isStdin := fromStdin != nil && fromStdin.flagSet == "" && fromStdin.name == name
			if !present && !isStdin && !hasPendingAttachment(name) {
				return nil, newUsageError(fmt.Sprintf("The flag --%s is required.", cliFlagName(name, cfg.flagCase)), ExitInvalidInput)
			}
		}
	}

	if fsErr := checkFlagSets(resolvedSets, flagSetProvided); fsErr != "" {
		return nil, newUsageError(fsErr, ExitInvalidInput)
	}

	if fromStdin != nil {
		text, tErr := standardInputText(ioCfg)
		if tErr != nil {
			return nil, tErr
		}
		val, vErr := valueOf(fromStdin.flagName, text, fromStdin.prop)
		if vErr != nil {
			return nil, vErr
		}
		valueMap(fromStdin.flagSet)[fromStdin.name] = val
	}

	for _, pending := range pendingAttachments {
		if !pending.repeated {
			handle, uErr := upload(capabilityID, pending.spec)
			if uErr != nil {
				return nil, uErr
			}
			input[pending.name] = handle
		} else {
			handles := make([]any, len(pending.specs))
			for i, spec := range pending.specs {
				handle, uErr := upload(capabilityID, spec)
				if uErr != nil {
					return nil, uErr
				}
				handles[i] = handle
			}
			input[pending.name] = handles
		}
	}

	for prop, obj := range reconstructFlagSets(resolvedSets, flagSetValues) {
		input[prop] = obj
	}

	return input, nil
}

func parseJSNumber(text string) (any, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || strings.ContainsRune(trimmed, '_') {
		return nil, false
	}
	n, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return nil, false
	}
	if math.Trunc(n) == n && math.Abs(n) < 9007199254740992 {
		return int64(n), true
	}
	return n, true
}

func valueOf(name, text string, property map[string]any) (any, *usageError) {
	if vals, ok := stringEnumOf(property); ok {
		if !slices.Contains(vals, text) {
			return nil, newUsageError(fmt.Sprintf("The flag --%s must be one of: %s.", name, strings.Join(vals, ", ")), ExitInvalidInput)
		}
		return text, nil
	}
	kind, _ := property["type"].(string)
	switch kind {
	case "integer", "number":
		v, ok := parseJSNumber(text)
		if ok && kind == "integer" {
			switch n := v.(type) {
			case int64:
			case float64:
				if math.Trunc(n) != n {
					ok = false
				}
			default:
				ok = false
			}
		}
		if !ok {
			kindWord := "a number"
			if kind == "integer" {
				kindWord = "an integer"
			}
			return nil, newUsageError(fmt.Sprintf("The flag --%s must be %s.", name, kindWord), ExitInvalidInput)
		}
		return v, nil
	case "string":
		return text, nil
	default:
		var parsed any
		if err := json.Unmarshal([]byte(text), &parsed); err != nil {
			return nil, newUsageError(fmt.Sprintf("The flag --%s must be JSON.", name), ExitInvalidInput)
		}
		return parsed, nil
	}
}

func sliceStartsWith(s, prefix []string) bool {
	if len(prefix) > len(s) {
		return false
	}
	for i := range prefix {
		if s[i] != prefix[i] {
			return false
		}
	}
	return true
}
