package cli

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/template"
)

type cliFlagSet struct{ primary string }
type cliFlagSets map[string]cliFlagSet

type cliFlagConfig struct {
	flagCase flagCase
	flagSets cliFlagSets
}

func (c cliFlagConfig) withoutFlagSets() cliFlagConfig {
	return cliFlagConfig{flagCase: c.flagCase}
}

type cliFlagSetChild struct {
	property, flagName string
	required           bool
	declared, resolved map[string]any
}

type resolvedCLIFlagSet struct {
	property, label string
	required        bool
	children        []cliFlagSetChild
}

func stringAt(m map[string]any, key string) string {
	s, _ := m[key].(string)
	return s
}

func stringSlice(raw any) ([]string, bool) {
	switch list := raw.(type) {
	case []string:
		return list, true
	case []any:
		out := make([]string, len(list))
		for i, item := range list {
			s, ok := item.(string)
			if !ok {
				return nil, false
			}
			out[i] = s
		}
		return out, true
	default:
		return nil, false
	}
}

func requiredSetOf(schema map[string]any) map[string]bool {
	out := map[string]bool{}
	req, _ := stringSlice(schema["required"])
	for _, s := range req {
		out[s] = true
	}
	return out
}

func targetHasCLISurface(declared map[string]any) bool {
	surfaces, _ := stringSlice(declared["surfaces"])
	return slices.Contains(surfaces, "cli")
}

func rawTargetFlagSets(catalog map[string]any, target string) (any, bool) {
	raw, ok := objectAt(objectAt(objectAt(objectAt(catalog, "targets"), target), "options"), "cli")["flagSets"]
	return raw, ok
}

func isExactFlagName(name string) bool {
	return len(name) > 0 && !strings.HasPrefix(name, "-") && !strings.ContainsFunc(name, func(r rune) bool {
		return unicode.IsSpace(r) || r == '\ufeff'
	})
}

func isValidCLIFlagSegment(name string, fc flagCase) bool {
	if fc == flagCaseExact {
		return isExactFlagName(name)
	}
	return isWord(name)
}

func flagSetChildFlag(prefix, primary, child string, fc flagCase) (string, bool) {
	if primary != "" && child == primary {
		return prefix, true
	}
	slug := cliFlagName(child, fc)
	if !isValidCLIFlagSegment(slug, fc) {
		return slug, false
	}
	return prefix + "-" + slug, true
}

func compareFlagOrder(reqA, reqB bool, flagA, flagB, keyA, keyB string) int {
	if reqA != reqB {
		if reqA {
			return -1
		}
		return 1
	}
	return cmp.Or(strings.Compare(flagA, flagB), strings.Compare(keyA, keyB))
}

func flagSetPropSet(sets []resolvedCLIFlagSet) map[string]bool {
	out := make(map[string]bool, len(sets))
	for _, fs := range sets {
		out[fs.property] = true
	}
	return out
}

func flagSetsOf(catalog map[string]any, target, id string) cliFlagSets {
	if _, isCap := objectAt(catalog, "capabilities")[id]; !isCap {
		return nil
	}
	rawAll, _ := rawTargetFlagSets(catalog, target)
	all, _ := rawAll.(map[string]any)
	entry, _ := all[id].(map[string]any)
	result := cliFlagSets{}
	for prop, rawDef := range entry {
		if def, ok := rawDef.(map[string]any); ok {
			result[prop] = cliFlagSet{primary: stringAt(def, "primary")}
		}
	}
	if len(result) == 0 {
		return nil
	}
	return result
}

func aliasFlagSets(catalog map[string]any, target string, alias *aliasEntry) cliFlagSets {
	if alias == nil || alias.kind != aliasCapability {
		return nil
	}
	sets := flagSetsOf(catalog, target, alias.id)
	if len(alias.fixedInput) == 0 {
		return sets
	}
	remaining := cliFlagSets{}
	for prop, def := range sets {
		if _, fixed := alias.fixedInput[prop]; !fixed {
			remaining[prop] = def
		}
	}
	if len(remaining) == 0 {
		return nil
	}
	return remaining
}

func resolveCLIFlagSets(input map[string]any, cfg cliFlagConfig) []resolvedCLIFlagSet {
	props, ok := input["properties"].(map[string]any)
	if !ok || len(cfg.flagSets) == 0 {
		return nil
	}
	fc := cfg.flagCase
	defs, topRequired := defsMap(input), requiredSetOf(input)
	var sortedProps []string
	for prop := range cfg.flagSets {
		if _, exists := props[prop]; exists {
			sortedProps = append(sortedProps, prop)
		}
	}
	slices.SortFunc(sortedProps, func(a, b string) int {
		return cmp.Or(strings.Compare(cliFlagName(a, fc), cliFlagName(b, fc)), strings.Compare(a, b))
	})
	resolved := make([]resolvedCLIFlagSet, 0, len(sortedProps))
	for _, prop := range sortedProps {
		declaredProp := objectAt(props, prop)
		resolvedProp := acidcat.Resolve(declaredProp, defs)
		childProps, hasChildren := resolvedProp["properties"].(map[string]any)
		if resolvedProp["type"] != "object" || !hasChildren {
			continue
		}
		childRequired, prefix, primary := requiredSetOf(resolvedProp), cliFlagName(prop, fc), cfg.flagSets[prop].primary
		if _, exists := childProps[primary]; !exists {
			primary = ""
		}
		children := make([]cliFlagSetChild, 0, len(childProps))
		for child := range childProps {
			childDeclared := objectAt(childProps, child)
			flagName := prefix + "-" + cliFlagName(child, fc)
			if primary != "" && child == primary {
				flagName = prefix
			}
			children = append(children, cliFlagSetChild{
				property: child, flagName: flagName, required: childRequired[child],
				declared: childDeclared, resolved: acidcat.Resolve(childDeclared, defs),
			})
		}
		slices.SortFunc(children, func(a, b cliFlagSetChild) int {
			return compareFlagOrder(a.required, b.required, a.flagName, b.flagName, a.property, b.property)
		})
		resolved = append(resolved, resolvedCLIFlagSet{
			property: prop, label: cmp.Or(stringAt(declaredProp, "title"), stringAt(resolvedProp, "title"), prefix),
			required: topRequired[prop], children: children,
		})
	}
	return resolved
}

func inputFlagNames(input map[string]any, cfg cliFlagConfig) []string {
	props, ok := input["properties"].(map[string]any)
	if !ok {
		return nil
	}
	resolvedSets := resolveCLIFlagSets(input, cfg)
	flagSetProps := flagSetPropSet(resolvedSets)
	var names []string
	for _, prop := range sortedKeys(props) {
		if !flagSetProps[prop] {
			names = append(names, cliFlagSpellings(prop, cfg.flagCase)...)
		}
	}
	for _, fs := range resolvedSets {
		for _, child := range fs.children {
			names = append(names, cliFlagSpellings(child.flagName, cfg.flagCase)...)
		}
	}
	return names
}

func checkFlagSets(flagSets []resolvedCLIFlagSet, providedByFlagSet map[string]map[string]bool) string {
	for _, fs := range flagSets {
		provided := providedByFlagSet[fs.property]
		if !fs.required && len(provided) == 0 {
			continue
		}
		for _, child := range fs.children {
			if child.required && !provided[child.property] {
				if fs.required {
					return fmt.Sprintf("The flag --%s is required.", child.flagName)
				}
				return fmt.Sprintf("The flag --%s is required when setting %s.", child.flagName, fs.label)
			}
		}
	}
	return ""
}

func reconstructFlagSets(flagSets []resolvedCLIFlagSet, valuesByFlagSet map[string]map[string]any) map[string]map[string]any {
	result := map[string]map[string]any{}
	for _, fs := range flagSets {
		if childValues := valuesByFlagSet[fs.property]; len(childValues) > 0 {
			result[fs.property] = maps.Clone(childValues)
		} else if fs.required {
			result[fs.property] = map[string]any{}
		}
	}
	return result
}

func isCLIAttachmentSchema(declared map[string]any, defs map[string]map[string]any) bool {
	resolved := acidcat.Resolve(declared, defs)
	_, isEnum := stringEnumOf(resolved)
	return !isEnum && resolved["type"] == "string" &&
		(declared["format"] == facts.AttachmentFormat || resolved["format"] == facts.AttachmentFormat)
}

func validateTargetFlagSets(catalog map[string]any, target string, capabilities map[string]any, types map[string]map[string]any, fc flagCase, errs *[]string) map[string]cliFlagSets {
	valid := map[string]cliFlagSets{}
	rawFlagSets, hasFlagSets := rawTargetFlagSets(catalog, target)
	if !hasFlagSets {
		return valid
	}
	where := "target " + target
	rawMap, isObj := rawFlagSets.(map[string]any)
	if !isObj {
		*errs = append(*errs, where+": options.cli.flagSets must be an object")
		return valid
	}
	for _, id := range sortedKeys(rawMap) {
		capEntry, isCap := capabilities[id].(map[string]any)
		if !isCap {
			*errs = append(*errs, fmt.Sprintf("%s: options.cli.flagSets refers to %s, which is not a capability in the catalog of the target", where, id))
			continue
		}
		entryMap, isEntryObj := rawMap[id].(map[string]any)
		if !isEntryObj || len(entryMap) == 0 {
			*errs = append(*errs, fmt.Sprintf("%s: options.cli.flagSets.%s must be a non-empty object", where, id))
			continue
		}
		var props map[string]any
		var defs map[string]map[string]any
		if rawInput, ok := capEntry["input"].(map[string]any); ok {
			schema := acidcat.CLIInputSchema(rawInput, types)
			props, defs = objectAt(schema, "properties"), defsMap(schema)
		}
		entrySets := cliFlagSets{}
		for _, prop := range sortedKeys(entryMap) {
			if fs, ok := validateFlagSetProp(target, id, prop, entryMap[prop], props, defs, fc, errs); ok {
				entrySets[prop] = fs
			}
		}
		if len(entrySets) > 0 {
			valid[id] = entrySets
		}
	}
	return valid
}

func validateFlagSetProp(target, id, prop string, rawDef any, props map[string]any, defs map[string]map[string]any, fc flagCase, errs *[]string) (cliFlagSet, bool) {
	at := fmt.Sprintf("target %s: flag set %s.%s", target, id, prop)
	fail := func(msg string) (cliFlagSet, bool) {
		*errs = append(*errs, msg)
		return cliFlagSet{}, false
	}
	def, ok := rawDef.(map[string]any)
	if !ok {
		return fail(at + " must be an object")
	}
	var unknown []string
	for _, k := range sortedKeys(def) {
		if k != "primary" && !strings.HasPrefix(k, "x-") {
			unknown = append(unknown, k)
		}
	}
	if len(unknown) > 0 {
		return fail(fmt.Sprintf("%s has unknown member %s", at, strings.Join(unknown, ", ")))
	}
	primary := stringAt(def, "primary")
	if _, hasPrimary := def["primary"]; hasPrimary && primary == "" {
		return fail(at + ": primary must be a non-empty string")
	}
	if _, exists := props[prop]; !exists {
		return fail(fmt.Sprintf("%s is not a top-level input property of %s in target %s", at, id, target))
	}
	if prefix := cliFlagName(prop, fc); !isValidCLIFlagSegment(prefix, fc) {
		return fail(template.Fill(facts.BadFlagNameMessage, map[string]string{"id": id, "property": prop, "flag": prefix}))
	}
	resolvedProp := acidcat.Resolve(objectAt(props, prop), defs)
	childProps, hasChildren := resolvedProp["properties"].(map[string]any)
	if resolvedProp["type"] != "object" || !hasChildren || len(childProps) == 0 {
		return fail(at + ` must have type "object" and a non-empty properties object`)
	}
	if primary != "" {
		if _, exists := childProps[primary]; !exists {
			return fail(fmt.Sprintf("%s: primary %s is not a property of %s", at, primary, prop))
		}
		if !requiredSetOf(resolvedProp)[primary] {
			return fail(fmt.Sprintf("%s: primary %s must be in required", at, primary))
		}
		if acidcat.Resolve(objectAt(childProps, primary), defs)["type"] == "boolean" {
			return fail(fmt.Sprintf("%s: primary %s must not be a boolean", at, primary))
		}
	}
	valid := true
	for _, child := range sortedKeys(childProps) {
		childDeclared := objectAt(childProps, child)
		if child == whereFlag {
			if _, isFilter := FilterFieldsOf(childDeclared, defs); isFilter {
				*errs = append(*errs, fmt.Sprintf("%s: child property %s must not be a filter flag", at, child))
				valid = false
			}
		}
		resolvedChild := acidcat.Resolve(childDeclared, defs)
		items, hasItems := resolvedChild["items"].(map[string]any)
		if isCLIAttachmentSchema(childDeclared, defs) || (resolvedChild["type"] == "array" && hasItems && isCLIAttachmentSchema(items, defs)) {
			*errs = append(*errs, fmt.Sprintf("%s: child property %s must not be an attachment input", at, child))
			valid = false
		}
	}
	return cliFlagSet{primary: primary}, valid
}
