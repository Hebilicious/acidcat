package cli

import (
	"encoding/json"
	"strings"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/template"
)

const whereFlag = "where"

type filterScalar struct {
	kind       string
	enumValues []string
}

type FilterField struct {
	Field     string
	Schema    map[string]any
	scalar    filterScalar
	validator *acidcat.Validator
}

func NewFilterField(name string, schema map[string]any, defs map[string]map[string]any) FilterField {
	v, _ := acidcat.NewValidator(schema, defs)
	scalar, ok := filterableScalarKind(schema, defs)
	if !ok {
		scalar = filterScalar{kind: "string"}
	}
	return FilterField{
		Field:     name,
		Schema:    schema,
		scalar:    scalar,
		validator: v,
	}
}

func (f FilterField) accepts(value any) bool {
	if f.validator == nil {
		return true
	}
	return f.validator.Issues(value) == ""
}

func filterFieldName(field map[string]any) (string, bool) {
	if raw, exists := field["const"]; exists {
		s, ok := raw.(string)
		return s, ok
	}
	enumVals, ok := field["enum"].([]any)
	if ok && len(enumVals) == 1 {
		s, ok := enumVals[0].(string)
		return s, ok
	}
	return "", false
}

func isScalarTypeName(kind string) bool {
	return kind == "string" || kind == "integer" || kind == "number" || kind == "boolean"
}

func scalarFilterKind(schema map[string]any, defs map[string]map[string]any) (filterScalar, bool) {
	resolved := acidcat.Resolve(schema, defs)
	if values, ok := stringEnumOf(resolved); ok {
		return filterScalar{kind: "enum", enumValues: values}, true
	}
	if kind, ok := resolved["type"].(string); ok && isScalarTypeName(kind) {
		return filterScalar{kind: kind}, true
	}
	return filterScalar{}, false
}

func isNullSchema(schema map[string]any, defs map[string]map[string]any) bool {
	kind, _ := acidcat.Resolve(schema, defs)["type"].(string)
	return kind == "null"
}

func typePair(raw any) ([]string, bool) {
	switch types := raw.(type) {
	case []string:
		return types, len(types) == 2
	case []any:
		if len(types) != 2 {
			return nil, false
		}
		out := make([]string, 2)
		for i, item := range types {
			text, ok := item.(string)
			if !ok {
				return nil, false
			}
			out[i] = text
		}
		return out, true
	default:
		return nil, false
	}
}

func filterableScalarKind(schema map[string]any, defs map[string]map[string]any) (filterScalar, bool) {
	if scalar, ok := scalarFilterKind(schema, defs); ok {
		return scalar, true
	}
	resolved := acidcat.Resolve(schema, defs)
	if rawEnum, ok := resolved["enum"].([]any); ok && len(rawEnum) > 0 {
		stringsOut := make([]string, 0, len(rawEnum))
		valid := true
		for _, item := range rawEnum {
			if item == nil {
				continue
			}
			text, ok := item.(string)
			if !ok {
				valid = false
				break
			}
			stringsOut = append(stringsOut, text)
		}
		if valid && len(stringsOut) > 0 {
			return filterScalar{kind: "enum", enumValues: stringsOut}, true
		}
	}
	if types, ok := typePair(resolved["type"]); ok {
		hasNull := false
		scalarKind := ""
		for _, text := range types {
			if text == "null" {
				hasNull = true
			} else if isScalarTypeName(text) {
				scalarKind = text
			}
		}
		if hasNull && scalarKind != "" {
			return filterScalar{kind: scalarKind}, true
		}
	}
	anyOf, hasAnyOf := resolved["anyOf"]
	oneOf, hasOneOf := resolved["oneOf"]
	if hasAnyOf != hasOneOf {
		raw := anyOf
		if hasOneOf {
			raw = oneOf
		}
		if branches, ok := raw.([]any); ok && len(branches) == 2 {
			first, ok0 := branches[0].(map[string]any)
			second, ok1 := branches[1].(map[string]any)
			if ok0 && ok1 {
				if isNullSchema(first, defs) {
					return scalarFilterKind(second, defs)
				}
				if isNullSchema(second, defs) {
					return scalarFilterKind(first, defs)
				}
			}
		}
	}
	return filterScalar{}, false
}

func FilterFieldsOf(property map[string]any, defs map[string]map[string]any) ([]FilterField, bool) {
	resolved := acidcat.Resolve(property, defs)
	if resolved["type"] != "array" {
		return nil, false
	}
	rawItems, ok := resolved["items"].(map[string]any)
	if !ok {
		return nil, false
	}
	items := acidcat.Resolve(rawItems, defs)
	var branches []any
	if anyOf, ok := items["anyOf"].([]any); ok {
		branches = anyOf
	} else if oneOf, ok := items["oneOf"].([]any); ok {
		branches = oneOf
	} else {
		return nil, false
	}
	fields := make([]FilterField, 0, len(branches))
	for _, rawBranch := range branches {
		branch, ok := rawBranch.(map[string]any)
		if !ok {
			return nil, false
		}
		props, ok := acidcat.Resolve(branch, defs)["properties"].(map[string]any)
		if !ok {
			return nil, false
		}
		fieldProp, ok := props["field"].(map[string]any)
		if !ok {
			return nil, false
		}
		name, ok := filterFieldName(acidcat.Resolve(fieldProp, defs))
		if !ok {
			return nil, false
		}
		valuesProp, ok := props["values"].(map[string]any)
		if !ok {
			return nil, false
		}
		valuesSchema := acidcat.Resolve(valuesProp, defs)
		if valuesSchema["type"] != "array" {
			return nil, false
		}
		rawValueItems, ok := valuesSchema["items"].(map[string]any)
		if !ok {
			return nil, false
		}
		valueSchema := acidcat.Resolve(rawValueItems, defs)
		if _, ok := filterableScalarKind(valueSchema, defs); ok {
			fields = append(fields, NewFilterField(name, acidcat.DeepCopyMap(valueSchema), defs))
		}
	}
	return fields, true
}

func InputFilterFields(input map[string]any) ([]FilterField, bool) {
	props, ok := input["properties"].(map[string]any)
	if !ok {
		return nil, false
	}
	rawWhere, ok := props[whereFlag].(map[string]any)
	if !ok {
		return nil, false
	}
	return FilterFieldsOf(rawWhere, defsMap(input))
}

func filterPlaceholder(scalar filterScalar) string {
	if scalar.kind == "enum" {
		return strings.Join(scalar.enumValues, "|")
	}
	switch scalar.kind {
	case "boolean":
		return "true|false"
	case "":
		return "json"
	default:
		return scalar.kind
	}
}

func FilterList(input map[string]any) (string, bool) {
	fields, ok := InputFilterFields(input)
	if !ok {
		return "", false
	}
	lines := make([]string, 0, len(fields)+1)
	lines = append(lines, facts.FilterHelpHeader)
	for _, field := range fields {
		lines = append(lines, template.Fill(facts.FilterHelpLine, map[string]string{
			"field": field.Field,
			"value": filterPlaceholder(field.scalar),
		}))
	}
	return strings.Join(lines, "\n"), true
}

func parseFilterValue(scalar filterScalar, text string) any {
	switch scalar.kind {
	case "boolean":
		if text == "true" {
			return true
		}
		if text == "false" {
			return false
		}
		return text
	case "integer", "number":
		if n, ok := parseJSNumber(text); ok {
			return n
		}
		return text
	default:
		return text
	}
}

func isOperatorChar(r rune) bool {
	return strings.ContainsRune("!<=>~", r)
}

func parseOneFilter(fields []FilterField, text string) (map[string]any, *usageError) {
	start := strings.IndexFunc(text, isOperatorChar)
	if start < 0 {
		return nil, newUsageError(template.Fill(facts.FilterMessageNoOperator, map[string]string{
			"filter": text,
		}), ExitInvalidInput)
	}
	field := text[:start]
	rest := text[start:]
	end := strings.IndexFunc(rest, func(r rune) bool { return !isOperatorChar(r) })
	if end < 0 {
		end = len(rest)
	}
	op := rest[:end]
	list := rest[end:]
	if op != "=" && op != "!=" {
		return nil, newUsageError(template.Fill(facts.FilterMessageOtherOperator, map[string]string{
			"filter":   text,
			"operator": op,
			"field":    field,
		}), ExitInvalidInput)
	}
	var found *FilterField
	for i := range fields {
		if fields[i].Field == field {
			found = &fields[i]
			break
		}
	}
	if found == nil {
		names := make([]string, len(fields))
		for i, f := range fields {
			names[i] = f.Field
		}
		return nil, newUsageError(template.Fill(facts.FilterMessageUnknownField, map[string]string{
			"filter": text,
			"field":  field,
			"fields": strings.Join(names, ", "),
		}), ExitInvalidInput)
	}
	if list == "" {
		return nil, newUsageError(template.Fill(facts.FilterMessageNoValue, map[string]string{
			"filter": text,
			"field":  field,
		}), ExitInvalidInput)
	}
	parts := strings.Split(list, ",")
	values := make([]any, 0, len(parts))
	for _, rawVal := range parts {
		parsed := parseFilterValue(found.scalar, rawVal)
		if !found.accepts(parsed) {
			schemaText := marshalJSON(found.Schema, false)
			return nil, newUsageError(template.Fill(facts.FilterMessageRefusedValue, map[string]string{
				"value":  rawVal,
				"field":  field,
				"filter": text,
				"schema": schemaText,
			}), ExitInvalidInput)
		}
		values = append(values, parsed)
	}
	return map[string]any{
		"field":  field,
		"op":     op,
		"values": values,
	}, nil
}

func ParseFilters(fields []FilterField, texts []string) ([]any, *usageError) {
	if len(texts) == 1 {
		var parsed any
		if err := json.Unmarshal([]byte(texts[0]), &parsed); err == nil {
			if arr, ok := parsed.([]any); ok {
				return arr, nil
			}
		}
	}
	result := make([]any, 0, len(texts))
	for _, text := range texts {
		filter, err := parseOneFilter(fields, text)
		if err != nil {
			return nil, err
		}
		result = append(result, filter)
	}
	return result, nil
}
