package catalog

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type OutputView struct {
	Select           string `json:"select"`
	ContentMediaType string `json:"contentMediaType"`
}

var (
	viewName      = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
	textMediaType = regexp.MustCompile("^text/[a-zA-Z0-9!#$%&'*+.^_`|~-]+$")
	badEscape     = regexp.MustCompile(`~([^01]|$)`)
	unescape      = strings.NewReplacer("~0", "~", "~1", "/")
)

func (v OutputView) tokens() ([]string, bool) {
	if v.Select == "" {
		return nil, true
	}
	path, ok := strings.CutPrefix(v.Select, "/")
	if !ok || badEscape.MatchString(path) {
		return nil, false
	}
	parts := strings.Split(path, "/")
	for i, token := range parts {
		parts[i] = unescape.Replace(token)
	}
	return parts, true
}

func arrayIndex(token string) (int, bool) {
	i, err := strconv.Atoi(token)
	return i, err == nil && i >= 0 && int64(i) < exactIntegerLimit && strconv.Itoa(i) == token
}

func (v OutputView) Project(value any) (any, bool) {
	tokens, ok := v.tokens()
	if !ok {
		return nil, false
	}
	for _, token := range tokens {
		switch current := value.(type) {
		case map[string]any:
			value, ok = current[token]
			if !ok {
				return nil, false
			}
		case []any:
			i, valid := arrayIndex(token)
			if !valid || i >= len(current) {
				return nil, false
			}
			value = current[i]
		default:
			return nil, false
		}
	}
	return value, true
}

func (c *Catalog) viewSchema(output Schema, tokens []string) Schema {
	resolve := func(s Schema) Schema {
		for n := 0; n <= len(c.types); n++ {
			if _, ref := s["$ref"]; !ref {
				return s
			}
			s = c.resolve(s)
		}
		return nil
	}
	schema := resolve(output)
	for _, token := range tokens {
		switch schema["type"] {
		case "array":
			index, ok := arrayIndex(token)
			if !ok {
				return nil
			}
			if max, declared := schema["maxItems"]; declared {
				limit, err := strconv.ParseFloat(fmt.Sprint(max), 64)
				if err != nil || float64(index) >= limit {
					return nil
				}
			}
			schema, _ = schema["items"].(Schema)
		default:
			schema, _ = asObject(schema["properties"])[token].(Schema)
		}
		schema = resolve(schema)
	}
	return schema
}

func (c *Catalog) viewProblems(id string, cap Capability) []string {
	if cap.Views != nil && len(cap.Views) == 0 {
		return []string{fmt.Sprintf("%s has invalid views", id)}
	}
	var problems []string
	for _, name := range sortedKeys(cap.Views) {
		view := cap.Views[name]
		tokens, valid := view.tokens()
		schema := c.viewSchema(cap.Output, tokens)
		enum, _ := stringSlice(schema["enum"])
		kind, typed := schema["type"]
		isString := kind == "string" || !typed && len(enum) > 0
		switch {
		case !viewName.MatchString(name):
			problems = append(problems, fmt.Sprintf("%s view %s is invalid", id, name))
		case !valid:
			problems = append(problems, fmt.Sprintf("%s view %s has an invalid pointer", id, name))
		case schema == nil:
			problems = append(problems, fmt.Sprintf("%s view %s selects an unknown path", id, name))
		case view.ContentMediaType != "application/json" && !(textMediaType.MatchString(view.ContentMediaType) && isString):
			problems = append(problems, fmt.Sprintf("%s view %s has an incompatible media type", id, name))
		}
	}
	return problems
}

func (c *Catalog) preferenceProblems(t named[Target]) []string {
	cli, _ := t.value.Options["cli"].(Schema)
	var problems []string
	if rawFlagCase, present := cli["flagCase"]; present {
		fc, ok := rawFlagCase.(string)
		if !ok || !slices.Contains(t.value.Surfaces, "cli") || (fc != "exact" && fc != "kebab" && fc != "any") {
			problems = append(problems, fmt.Sprintf("target %s has invalid flagCase", t.name))
		}
	}
	raw, present := cli["preferredViews"]
	if !present {
		return problems
	}
	choices, ok := raw.(Schema)
	if !ok || !slices.Contains(t.value.Surfaces, "cli") {
		return append(problems, fmt.Sprintf("target %s has invalid preferredViews", t.name))
	}
	for _, id := range sortedKeys(choices) {
		var views map[string]OutputView
		for _, entry := range c.capabilities {
			if entry.name == id && slices.Contains(entry.value.Audience, t.name) {
				views = entry.value.Views
				break
			}
		}
		names, _ := stringSlice(choices[id])
		unknown := func(name string) bool { _, exists := views[name]; return !exists }
		if len(names) == 0 || hasRepeat(names) || slices.ContainsFunc(names, unknown) {
			problems = append(problems, fmt.Sprintf("target %s has invalid preferredViews for %s", t.name, id))
		}
	}
	return problems
}
