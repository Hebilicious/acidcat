package cli

import (
	"maps"
	"slices"
	"strings"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/template"
)

const (
	callCapability = "callCapability"
	listCatalog    = "listCatalog"
	watchEvent     = "watchEvent"
)

var genericCommands = []string{callCapability, listCatalog, watchEvent}

type genericNames struct {
	call  string
	list  string
	watch string
	help  bool
}

var defaultGeneric = genericNames{call: callCapability, list: listCatalog, watch: watchEvent, help: true}

func isGenericName(name string) bool {
	for i, c := range name {
		letter := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
		if !letter && (i == 0 || !((c >= '0' && c <= '9') || c == '-')) {
			return false
		}
	}
	return name != ""
}

func checkGeneric(catalog map[string]any, target string, aliases []aliasEntry) (genericNames, []string) {
	settings := objectAt(objectAt(objectAt(objectAt(catalog, "targets"), target), "options"), "cli")
	raw, declared := settings["generic"]
	if !declared {
		return defaultGeneric, nil
	}
	var errors []string
	problem := func(tmpl string, parts map[string]string) {
		filled := map[string]string{"where": "target " + target}
		maps.Copy(filled, parts)
		errors = append(errors, template.Fill(tmpl, filled))
	}
	members, isObject := raw.(map[string]any)
	if raw == false {
		members, isObject = map[string]any{callCapability: false, listCatalog: false, watchEvent: false}, true
	}
	if !isObject {
		problem(facts.GenericMessageNotObject, nil)
		return defaultGeneric, errors
	}
	var unknown []string
	for _, key := range sortedKeys(members) {
		if key != "help" && !slices.Contains(genericCommands, key) && !strings.HasPrefix(key, "x-") {
			unknown = append(unknown, key)
		}
	}
	if len(unknown) > 0 {
		problem(facts.GenericMessageUnknownMember, map[string]string{"members": strings.Join(unknown, ", ")})
	}
	help, hasHelp := members["help"]
	if _, isBool := help.(bool); hasHelp && !isBool {
		problem(facts.GenericMessageBadHelp, nil)
	}

	capabilities := objectAt(catalog, "capabilities")
	taken := map[string]bool{}
	for id := range capabilities {
		word, _, _ := strings.Cut(id, ".")
		taken[word] = true
	}
	for _, alias := range aliases {
		word, _, _ := strings.Cut(alias.name, " ")
		taken[word] = true
	}
	used := map[string]bool{}
	nameOf := func(command string) string {
		value, given := members[command]
		if value == false {
			return ""
		}
		name, isText := value.(string)
		if !given {
			name = command
		} else if !isText {
			problem(facts.GenericMessageBadValue, map[string]string{"command": command})
			return command
		}
		switch {
		case !isGenericName(name):
			problem(facts.GenericMessageBadName, map[string]string{"name": name, "command": command})
		case taken[name]:
			problem(facts.GenericMessageNameTaken, map[string]string{"name": name, "command": command})
		case used[name]:
			problem(facts.GenericMessageNameTwice, map[string]string{"name": name})
		}
		used[name] = true
		return name
	}
	names := genericNames{call: nameOf(callCapability), list: nameOf(listCatalog), watch: nameOf(watchEvent), help: help != false}

	needsAlias := func(tmpl string, kind aliasKind, id string) {
		if firstAlias(aliases, kind, id) == nil {
			problem(tmpl, map[string]string{"id": id})
		}
	}
	if members[callCapability] == false {
		types := defsMap(catalog)
		for _, id := range sortedKeys(capabilities) {
			input, hasInput := objectAt(capabilities, id)["input"].(map[string]any)
			if !hasInput {
				continue
			}
			if _, hasProperties := acidcat.Resolve(input, types)["properties"].(map[string]any); !hasProperties {
				needsAlias(facts.GenericMessageCapabilityUnreachable, aliasCapability, id)
			}
		}
	}
	if members[watchEvent] == false {
		for _, id := range sortedKeys(objectAt(catalog, "events")) {
			needsAlias(facts.GenericMessageEventUnreachable, aliasEvent, id)
		}
	}
	return names, errors
}

func firstAlias(aliases []aliasEntry, kind aliasKind, id string) *aliasEntry {
	for i := range aliases {
		if aliases[i].kind == kind && aliases[i].id == id {
			return &aliases[i]
		}
	}
	return nil
}

func (r *aliasesResult) invocation(kind aliasKind, id string) string {
	name := r.generic.call
	if kind == aliasEvent {
		name = r.generic.watch
	}
	if name != "" {
		return name + " " + id
	}
	if alias := firstAlias(r.aliases, kind, id); alias != nil {
		return alias.name
	}
	return id
}

func isGeneric(first, name string) bool {
	return name != "" && first == name
}

func (names genericNames) helpLines(hasEvents bool) []string {
	if !names.help {
		return nil
	}
	var lines []string
	if names.call != "" {
		lines = append(lines, "  "+names.call+" <id> [input]")
	}
	if names.list != "" {
		lines = append(lines, "  "+names.list)
	}
	if names.watch != "" && hasEvents {
		lines = append(lines, "  "+names.watch+" <id> [flags] [--cursor <string>] [--max-age-ms <integer>]")
	}
	return lines
}
