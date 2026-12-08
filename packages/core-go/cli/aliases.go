package cli

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/template"
)

type Aliased interface {
	AliasOf() (member string, id string)
}

type CLIAliases struct {
	aliases  map[string]any
	defaults []string
	problems []string
}

func NewCLIAliases() *CLIAliases {
	return &CLIAliases{
		aliases: map[string]any{},
	}
}

func (a *CLIAliases) Alias(name string, of Aliased) *CLIAliases {
	member, id := of.AliasOf()
	a.aliases[name] = map[string]any{member: id}
	return a
}

func (a *CLIAliases) AliasWith(name string, of Aliased, fixed any) *CLIAliases {
	member, id := of.AliasOf()
	data, err := json.Marshal(fixed)
	if err != nil {
		a.problems = append(a.problems, fmt.Sprintf("the fixed input of the alias %s must serialize to a JSON object", name))
		return a
	}
	var raw any
	if err := json.Unmarshal(data, &raw); err != nil {
		a.problems = append(a.problems, fmt.Sprintf("the fixed input of the alias %s must serialize to a JSON object", name))
		return a
	}
	obj, ok := raw.(map[string]any)
	if !ok {
		a.problems = append(a.problems, fmt.Sprintf("the fixed input of the alias %s must serialize to a JSON object", name))
		return a
	}
	kept := map[string]any{}
	for k, v := range obj {
		if v != nil {
			kept[k] = v
		}
	}
	a.aliases[name] = map[string]any{
		member:  id,
		"input": kept,
	}
	return a
}

func (a *CLIAliases) AliasArguments(name string, of Aliased, arguments ...string) *CLIAliases {
	a.Alias(name, of)
	a.setArguments(name, arguments)
	return a
}

func (a *CLIAliases) AliasArgumentsWith(name string, of Aliased, fixed any, arguments ...string) *CLIAliases {
	a.AliasWith(name, of, fixed)
	a.setArguments(name, arguments)
	return a
}

func (a *CLIAliases) setArguments(name string, arguments []string) {
	if entry, ok := a.aliases[name].(map[string]any); ok {
		args := make([]any, len(arguments))
		for i, arg := range arguments {
			args[i] = arg
		}
		entry["arguments"] = args
	}
}

func (a *CLIAliases) AliasDefault(name string, of Aliased) *CLIAliases {
	a.Alias(name, of)
	a.defaults = append(a.defaults, name)
	return a
}

func (a *CLIAliases) AliasDefaultWith(name string, of Aliased, fixed any) *CLIAliases {
	a.AliasWith(name, of, fixed)
	a.defaults = append(a.defaults, name)
	return a
}

func (a *CLIAliases) IntoCLIOptions() (map[string]any, []string) {
	options := map[string]any{
		"aliases": acidcat.DeepCopyMap(a.aliases),
	}
	problems := append([]string(nil), a.problems...)
	switch len(a.defaults) {
	case 0:
	case 1:
		name := a.defaults[0]
		if strings.HasPrefix(name, "--") {
			problems = append(problems, fmt.Sprintf("the default alias %s is a flag alias. Make it a command alias", name))
		} else {
			options["default"] = name
		}
	default:
		problems = append(problems, fmt.Sprintf("the aliases %s are all default aliases. Give one at most", strings.Join(a.defaults, ", ")))
	}
	if len(problems) > 0 {
		return nil, problems
	}
	return options, nil
}

type aliasKind string

const (
	aliasCapability aliasKind = "capability"
	aliasEvent      aliasKind = "event"
)

func (k aliasKind) catalogMember() string {
	if k == aliasEvent {
		return "events"
	}
	return "capabilities"
}

type aliasEntry struct {
	name       string
	kind       aliasKind
	id         string
	fixedInput map[string]any
	arguments  []string
}

type aliasesResult struct {
	aliases      []aliasEntry
	defaultAlias *aliasEntry
	errors       []string
}

func isWord(word string) bool {
	if len(word) == 0 {
		return false
	}
	if word[0] < 'a' || word[0] > 'z' {
		return false
	}
	for _, part := range strings.Split(word, "-") {
		if len(part) == 0 {
			return false
		}
		for i := 0; i < len(part); i++ {
			c := part[i]
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
				return false
			}
		}
	}
	return true
}

func isAliasName(name string) bool {
	if word, ok := strings.CutPrefix(name, "--"); ok {
		return isWord(word)
	}
	parts := strings.Split(name, " ")
	if len(parts) > 2 {
		return false
	}
	for _, part := range parts {
		if !isWord(part) {
			return false
		}
	}
	return true
}

func checkAliases(catalog map[string]any, target string) aliasesResult {
	result := aliasesResult{
		aliases: []aliasEntry{},
		errors:  []string{},
	}
	targets, ok := catalog["targets"].(map[string]any)
	if !ok {
		return result
	}
	declared, ok := targets[target].(map[string]any)
	if !ok {
		return result
	}
	options, ok := declared["options"].(map[string]any)
	if !ok {
		return result
	}
	rawSettings, exists := options["cli"]
	if !exists {
		return result
	}
	place := "target " + target
	settings, ok := rawSettings.(map[string]any)
	if !ok {
		result.errors = append(result.errors, template.Fill(facts.AliasMessageSettingsNotObject, map[string]string{"where": place}))
		return result
	}
	hasCLI := false
	if surfaces, ok := declared["surfaces"].([]any); ok {
		for _, s := range surfaces {
			if str, ok := s.(string); ok && str == "cli" {
				hasCLI = true
				break
			}
		}
	}
	if !hasCLI {
		result.errors = append(result.errors, template.Fill(facts.AliasMessageNoCLISurface, map[string]string{"where": place}))
	}
	rawMembers, hasMembers := settings["aliases"]
	var members map[string]any
	if !hasMembers {
		members = map[string]any{}
	} else {
		m, ok := rawMembers.(map[string]any)
		if !ok {
			result.errors = append(result.errors, template.Fill(facts.AliasMessageAliasesNotObject, map[string]string{"where": place}))
			return result
		}
		members = m
	}

	types := defsMap(catalog)
	capabilities := objectAt(catalog, "capabilities")
	events := objectAt(catalog, "events")
	paths := make([]string, 0, len(capabilities))
	for id := range capabilities {
		paths = append(paths, strings.ReplaceAll(id, ".", " "))
	}
	names := sortedKeys(members)

	for _, name := range names {
		problem := func(tmpl string, extra map[string]string) {
			parts := map[string]string{"where": place, "name": name}
			for k, v := range extra {
				parts[k] = v
			}
			result.errors = append(result.errors, template.Fill(tmpl, parts))
		}
		if !isAliasName(name) {
			problem(facts.AliasMessageBadName, nil)
			continue
		}
		leading, _, twoWords := strings.Cut(name, " ")
		reserved := false
		if strings.HasPrefix(name, "--") {
			reserved = slices.Contains(facts.ProgramFlags, name)
		} else {
			reserved = slices.Contains(facts.GenericCommands, leading)
		}
		if reserved {
			if twoWords {
				problem(facts.AliasMessageReservedFirstWord, nil)
			} else {
				problem(facts.AliasMessageReservedName, nil)
			}
			continue
		}
		if slices.Contains(paths, name) {
			problem(facts.AliasMessageCommandPath, nil)
			continue
		}
		value, isObj := members[name].(map[string]any)
		if !isObj {
			problem(facts.AliasMessageBadTarget, nil)
			continue
		}
		capRaw, hasCap := value["capability"]
		evRaw, hasEv := value["event"]
		if hasCap && hasEv {
			problem(facts.AliasMessageBadTarget, nil)
			continue
		}
		var id string
		var kind aliasKind
		var entries map[string]any
		var what string
		if hasCap && capRaw != nil {
			s, ok := capRaw.(string)
			if !ok {
				problem(facts.AliasMessageBadTarget, nil)
				continue
			}
			id = s
			kind = aliasCapability
			entries = capabilities
			what = "a capability"
		} else if hasEv && evRaw != nil {
			s, ok := evRaw.(string)
			if !ok {
				problem(facts.AliasMessageBadTarget, nil)
				continue
			}
			id = s
			kind = aliasEvent
			entries = events
			what = "an event"
		} else {
			problem(facts.AliasMessageBadTarget, nil)
			continue
		}

		var unknown []string
		for _, k := range sortedKeys(value) {
			if k != "capability" && k != "event" && k != "input" && k != "arguments" && !strings.HasPrefix(k, "x-") {
				unknown = append(unknown, k)
			}
		}
		if len(unknown) > 0 {
			problem(facts.AliasMessageUnknownMember, map[string]string{"members": strings.Join(unknown, ", ")})
			continue
		}

		rawEntry, exists := entries[id]
		if !exists {
			problem(facts.AliasMessageNotInTarget, map[string]string{"id": id, "kind": what})
			continue
		}
		entry, _ := rawEntry.(map[string]any)
		var schema map[string]any
		if rawIn, ok := entry["input"].(map[string]any); ok {
			schema = acidcat.Resolve(rawIn, types)
		}
		var properties map[string]any
		if schema != nil {
			if p, ok := schema["properties"].(map[string]any); ok {
				properties = p
			}
		}

		var fixed map[string]any
		if rawFixed, hasFixed := value["input"]; hasFixed {
			fixedObj, ok := rawFixed.(map[string]any)
			if !ok {
				problem(facts.AliasMessageInputNotObject, nil)
				continue
			}
			if properties == nil {
				problem(facts.AliasMessageNoProperties, map[string]string{"id": id})
				continue
			}
			var extra []string
			for _, k := range sortedKeys(fixedObj) {
				if _, exists := properties[k]; !exists {
					extra = append(extra, k)
				}
			}
			if len(extra) > 0 {
				problem(facts.AliasMessageNotAProperty, map[string]string{"members": strings.Join(extra, ", "), "id": id})
				continue
			}
			fixed = acidcat.DeepCopyMap(fixedObj)
		}

		var required []string
		if schema != nil {
			if reqArr, ok := schema["required"].([]any); ok {
				for _, r := range reqArr {
					if s, ok := r.(string); ok {
						required = append(required, s)
					}
				}
			}
		}

		rawArgs, hasArgs := value["arguments"]
		arguments, argErrTmpl, argErrName := parseAliasArguments(name, rawArgs, hasArgs, paths, properties, required, fixed, types)
		if argErrTmpl != "" {
			problem(argErrTmpl, map[string]string{"argument": argErrName, "id": id})
			continue
		}

		result.aliases = append(result.aliases, aliasEntry{
			name:       name,
			kind:       kind,
			id:         id,
			fixedInput: fixed,
			arguments:  arguments,
		})
	}

	for _, alias := range result.aliases {
		if !strings.HasPrefix(alias.name, "--") && !strings.Contains(alias.name, " ") && len(alias.arguments) > 0 {
			prefix := alias.name + " "
			grouped := false
			for _, other := range result.aliases {
				if strings.HasPrefix(other.name, prefix) {
					grouped = true
					break
				}
			}
			if grouped {
				result.errors = append(result.errors, template.Fill(facts.AliasMessageGroupArguments, map[string]string{
					"where": place,
					"name":  alias.name,
				}))
			}
		}
	}

	rawDefault, hasDefault := settings["default"]
	if !hasDefault {
		return result
	}
	defaultName, isStr := rawDefault.(string)
	_, inMembers := members[defaultName]
	if !isStr || strings.HasPrefix(defaultName, "--") || !inMembers {
		result.errors = append(result.errors, template.Fill(facts.AliasMessageBadDefault, map[string]string{"where": place}))
		return result
	}
	var fallback *aliasEntry
	for i := range result.aliases {
		if result.aliases[i].name == defaultName {
			copied := result.aliases[i]
			fallback = &copied
			break
		}
	}
	if fallback == nil {
		return result
	}
	if len(fallback.arguments) > 0 {
		result.errors = append(result.errors, template.Fill(facts.AliasMessageDefaultArguments, map[string]string{
			"where": place,
			"name":  fallback.name,
		}))
	}
	flags := aliasFlagNames(catalog, fallback)
	for _, reserved := range facts.ProgramFlags {
		trimmed := strings.TrimPrefix(reserved, "--")
		if slices.Contains(flags, trimmed) {
			result.errors = append(result.errors, template.Fill(facts.AliasMessageDefaultHasReservedFlag, map[string]string{
				"where": place,
				"name":  fallback.name,
				"flag":  reserved,
			}))
		}
	}
	for _, alias := range result.aliases {
		if flagName, ok := strings.CutPrefix(alias.name, "--"); ok && slices.Contains(flags, flagName) {
			result.errors = append(result.errors, template.Fill(facts.AliasMessageFlagOfDefault, map[string]string{
				"where":   place,
				"name":    alias.name,
				"default": fallback.name,
			}))
		}
	}
	result.defaultAlias = fallback
	return result
}

func parseAliasArguments(
	name string,
	raw any,
	hasMember bool,
	paths []string,
	properties map[string]any,
	required []string,
	fixed map[string]any,
	types map[string]map[string]any,
) ([]string, string, string) {
	if !hasMember {
		return nil, "", ""
	}
	arr, ok := raw.([]any)
	if !ok {
		return nil, facts.AliasMessageArgumentsNotList, ""
	}
	arguments := make([]string, 0, len(arr))
	for _, item := range arr {
		s, ok := item.(string)
		if !ok {
			return nil, facts.AliasMessageArgumentsNotList, ""
		}
		arguments = append(arguments, s)
	}
	if len(arguments) == 0 {
		return arguments, "", ""
	}
	if strings.HasPrefix(name, "--") {
		return nil, facts.AliasMessageFlagAliasArguments, ""
	}
	prefix := name + " "
	for _, p := range paths {
		if strings.HasPrefix(p, prefix) {
			return nil, facts.AliasMessagePrefixDefaultArguments, ""
		}
	}
	if properties == nil {
		return nil, facts.AliasMessageArgumentsNoProperties, ""
	}
	for i, arg := range arguments {
		rawDeclared, exists := properties[arg]
		if !exists {
			return nil, facts.AliasMessageArgumentNotAProperty, arg
		}
		if fixed != nil {
			if _, isFixed := fixed[arg]; isFixed {
				return nil, facts.AliasMessageArgumentFixed, arg
			}
		}
		if slices.Contains(arguments[:i], arg) {
			return nil, facts.AliasMessageArgumentTwice, arg
		}
		declared, _ := rawDeclared.(map[string]any)
		prop := acidcat.Resolve(declared, types)
		_, isRepeated := repeatedItemsOf(prop, types)
		_, isEnum := stringEnumOf(prop)
		kind, _ := prop["type"].(string)
		isSimple := isEnum || kind == "integer" || kind == "number" || kind == "string"
		if !isRepeated && !isSimple {
			return nil, facts.AliasMessageArgumentKind, arg
		}
		if isRepeated && i+1 < len(arguments) {
			return nil, facts.AliasMessageRepeatedNotLast, arg
		}
		if !slices.Contains(required, arg) {
			for _, later := range arguments[i+1:] {
				if slices.Contains(required, later) {
					return nil, facts.AliasMessageOptionalBeforeRequired, arg
				}
			}
		}
	}
	return arguments, "", ""
}

type position struct {
	name     string
	repeated bool
}

type argumentsRead struct {
	args         []string
	missingValue string
}

type argRole int

const (
	roleFlag argRole = iota
	roleFlagValue
	rolePositional
)

func readArguments(args []string, positions []position, valueFlags []string) argumentsRead {
	takesValue := func(arg string, role argRole) bool {
		return role == roleFlag && !strings.Contains(arg, "=") && slices.Contains(valueFlags, arg)
	}
	roles := make([]argRole, len(args))
	for i, arg := range args {
		if i > 0 && takesValue(args[i-1], roles[i-1]) {
			roles[i] = roleFlagValue
		} else if strings.HasPrefix(arg, "-") {
			roles[i] = roleFlag
		} else {
			roles[i] = rolePositional
		}
	}
	if len(args) > 0 && takesValue(args[len(args)-1], roles[len(roles)-1]) {
		return argumentsRead{missingValue: args[len(args)-1]}
	}
	var given []string
	for i, arg := range args {
		if roles[i] == roleFlag {
			if name, _, _, ok := splitFlag(arg); ok {
				given = append(given, name)
			}
		}
	}
	var open []position
	for _, pos := range positions {
		if !slices.Contains(given, pos.name) {
			open = append(open, pos)
		}
	}
	read := make([]string, 0, len(args))
	next := 0
	for i, arg := range args {
		switch roles[i] {
		case roleFlag:
			read = append(read, arg)
		case roleFlagValue:
			if len(read) > 0 {
				read[len(read)-1] = read[len(read)-1] + "=" + arg
			}
		case rolePositional:
			if next < len(open) {
				pos := open[next]
				read = append(read, "--"+pos.name+"="+arg)
				if !pos.repeated {
					next++
				}
			} else {
				read = append(read, arg)
			}
		}
	}
	return argumentsRead{args: read}
}
