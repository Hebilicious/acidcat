// Package catalog writes an AcidCat catalog in Go, and renders it to the JSON document the toolchain checks.
package catalog

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// Schema is a JSON Schema 2020-12 schema, written as a plain map. A schema in a catalog is a JSON object, so the
// boolean schemas true and false cannot be written. Write Schema{} for any value and Schema{"not": Schema{}} for no
// value.
type Schema = map[string]any

type Target struct {
	// Surfaces serve the target, such as "typescript" and "webmcp".
	Surfaces    []string
	Description string
	// Options are settings for the surfaces, in a form each surface defines.
	Options Schema
}

type Capability struct {
	// Description says what the capability does for its caller, written for people and agents.
	Description string
	// Audience lists the targets the capability is offered to. Empty means no target.
	Audience []string
	Access   any
	// Input must describe an object. Nil means an empty object.
	Input Schema
	// Output describes a successful call's value. Nil means null.
	Output Schema
	Views  map[string]OutputView
	// Failures are keyed by tag.
	Failures map[string]Schema
	// ReadOnly is true when a call changes nothing anyone can observe. A hint for clients.
	ReadOnly bool
	// Destructive is true when a call can delete or overwrite something that a client can see, and false when a call
	// only adds. Nil leaves it out. A hint for clients.
	Destructive *bool
	// Idempotent is true when a second call with the same input has no further effect that a client can see. Nil
	// leaves it out. A hint for clients.
	Idempotent *bool
	// State describes a value that clients can observe.
	State                 Schema
	InputPropertyAudience map[string][]string
}

type Event struct {
	// Description says what happens, and when the provider sends an occurrence, written for people and agents.
	Description string
	// Audience lists the targets the event is offered to. Empty means no target.
	Audience []string
	Access   any
	// Input is the input schema of a subscription, for example a filter. It must describe an object. Nil means an
	// empty object.
	Input Schema
	// Payload describes the data of each occurrence. It must describe an object. Nil means an empty object.
	Payload Schema
}

var (
	idPattern        = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$`)
	namePattern      = regexp.MustCompile(`^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?$`)
	typeNamePattern  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)
	referencePattern = regexp.MustCompile(`^#/\$defs/([A-Za-z][A-Za-z0-9_]*)$`)
)

type named[T any] struct {
	name  string
	value T
}

type Catalog struct {
	scopes       []string
	title        string
	description  string
	targets      []named[Target]
	types        []named[Schema]
	capabilities []named[Capability]
	events       []named[Event]
	duplicates   []string
}

func New(title, description string) *Catalog {
	return &Catalog{title: title, description: description}
}

func (c *Catalog) Scopes(names ...string) *Catalog {
	c.scopes = append([]string{}, names...)
	return c
}

func (c *Catalog) Target(name string, target Target) *Catalog {
	if c.target(name) != nil {
		c.duplicates = append(c.duplicates, fmt.Sprintf("the target %s is declared twice", name))
	}
	c.targets = append(c.targets, named[Target]{name, target})
	return c
}

// Type declares a shared type, and returns the schema that references it.
func (c *Catalog) Type(name string, schema Schema) Schema {
	if c.typeNamed(name) != nil {
		c.duplicates = append(c.duplicates, fmt.Sprintf("the type %s is declared twice", name))
	}
	c.types = append(c.types, named[Schema]{name, schema})
	return Schema{"$ref": "#/$defs/" + name}
}

var filterableTypes = []string{"string", "integer", "number", "boolean"}

// Where returns the schema of the input property where (spec/extensions/filters.md): one filter schema for each
// filterable field of the item schema, in code point order. The item schema, and each of its properties, can
// reference a type declared before. When the item schema has no filterable field, Validate and Render report it.
func (c *Catalog) Where(item Schema) Schema {
	properties, _ := c.resolve(item)["properties"].(map[string]any)
	filters := []any{}
	for _, field := range sortedKeys(properties) {
		schema, ok := properties[field].(map[string]any)
		if !ok {
			continue
		}
		values := c.filterValueSchema(schema)
		if values == nil {
			continue
		}
		filters = append(filters, Schema{
			"properties": Schema{
				"field":  Schema{"const": field},
				"op":     Schema{"enum": []any{"=", "!="}},
				"values": Schema{"items": values, "minItems": 1, "type": "array"},
			},
			"required": []any{"field", "op", "values"},
			"type":     "object",
		})
	}
	if len(filters) == 0 {
		c.duplicates = append(c.duplicates, "the item schema of Where has no filterable field: an enum of strings, a string, an integer, a number, a boolean, or an array of one of them")
	}
	return Schema{
		"description": "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).",
		"items":       Schema{"anyOf": filters},
		"type":        "array",
	}
}

func (c *Catalog) filterValueSchema(schema Schema) Schema {
	if c.filterableScalar(schema) {
		return schema
	}
	resolved := c.resolve(schema)
	if resolved["type"] == "array" {
		if items, ok := resolved["items"].(map[string]any); ok && c.filterableScalar(items) {
			return items
		}
	}
	return nil
}

func (c *Catalog) scalarFilterSchema(schema Schema) bool {
	resolved := c.resolve(schema)
	if values, ok := resolved["enum"].([]any); ok && len(values) > 0 && allStrings(values) {
		return true
	}
	if values, ok := resolved["enum"].([]string); ok && len(values) > 0 {
		return true
	}
	kind, ok := resolved["type"].(string)
	return ok && slices.Contains(filterableTypes, kind)
}

func (c *Catalog) nullSchema(schema Schema) bool {
	return c.resolve(schema)["type"] == "null"
}

func (c *Catalog) filterableScalar(schema Schema) bool {
	if c.scalarFilterSchema(schema) {
		return true
	}
	resolved := c.resolve(schema)
	if values, ok := resolved["enum"].([]any); ok && len(values) > 0 && allStringsOrNullWithString(values) {
		return true
	}
	if types, ok := stringSlice(resolved["type"]); ok && len(types) == 2 && slices.Contains(types, "null") {
		for _, kind := range types {
			if kind != "null" && slices.Contains(filterableTypes, kind) {
				return true
			}
		}
	}
	anyOf, hasAnyOf := resolved["anyOf"]
	oneOf, hasOneOf := resolved["oneOf"]
	if hasAnyOf != hasOneOf {
		raw := anyOf
		if hasOneOf {
			raw = oneOf
		}
		if branches, ok := schemaSlice(raw); ok && len(branches) == 2 {
			return (c.nullSchema(branches[0]) && c.scalarFilterSchema(branches[1])) ||
				(c.nullSchema(branches[1]) && c.scalarFilterSchema(branches[0]))
		}
	}
	return false
}

func allStrings(values []any) bool {
	for _, value := range values {
		if _, ok := value.(string); !ok {
			return false
		}
	}
	return true
}

func allStringsOrNullWithString(values []any) bool {
	hasString := false
	for _, value := range values {
		if value == nil {
			continue
		}
		if _, ok := value.(string); !ok {
			return false
		}
		hasString = true
	}
	return hasString
}

func stringSlice(value any) ([]string, bool) {
	switch values := value.(type) {
	case []string:
		return values, true
	case []any:
		out := make([]string, len(values))
		for i, item := range values {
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

func schemaSlice(value any) ([]Schema, bool) {
	values, ok := value.([]any)
	if !ok {
		return nil, false
	}
	out := make([]Schema, len(values))
	for i, item := range values {
		branch, ok := item.(map[string]any)
		if !ok || branch == nil {
			return nil, false
		}
		out[i] = branch
	}
	return out, true
}

func (c *Catalog) Capability(id string, capability Capability) *Catalog {
	for _, existing := range c.capabilities {
		if existing.name == id {
			c.duplicates = append(c.duplicates, fmt.Sprintf("the capability %s is declared twice", id))
		}
	}
	c.capabilities = append(c.capabilities, named[Capability]{id, capability})
	return c
}

func (c *Catalog) Event(id string, event Event) *Catalog {
	for _, existing := range c.events {
		if existing.name == id {
			c.duplicates = append(c.duplicates, fmt.Sprintf("the event %s is declared twice", id))
		}
	}
	c.events = append(c.events, named[Event]{id, event})
	return c
}

// Validate returns the catalog rules this catalog breaks. It is empty when the catalog conforms.
func (c *Catalog) Validate() []string {
	problems := append([]string{}, c.duplicates...)
	for _, t := range c.targets {
		problems = append(problems, c.preferenceProblems(t)...)
		if !namePattern.MatchString(t.name) {
			problems = append(problems, fmt.Sprintf("the target name %s is malformed", t.name))
		}
		if len(t.value.Surfaces) == 0 {
			problems = append(problems, fmt.Sprintf("the target %s has no surfaces", t.name))
		}
		if hasRepeat(t.value.Surfaces) {
			problems = append(problems, fmt.Sprintf("the target %s repeats a surface", t.name))
		}
		for _, surface := range t.value.Surfaces {
			if !namePattern.MatchString(surface) {
				problems = append(problems, fmt.Sprintf("the target %s names the malformed surface %s", t.name, surface))
			}
		}
	}
	for _, t := range c.types {
		if !typeNamePattern.MatchString(t.name) {
			problems = append(problems, fmt.Sprintf("the type name %s is malformed", t.name))
		}
		if t.value == nil {
			// A nil map would render as null.
			problems = append(problems, fmt.Sprintf("the type %s is not a JSON object", t.name))
		}
		for _, problem := range c.referenceProblems(t.value) {
			problems = append(problems, fmt.Sprintf("the type %s %s", t.name, problem))
		}
	}
	for _, entry := range c.capabilities {
		id, capability := entry.name, entry.value
		problems = append(problems, c.entryProblems(id, capability.Description, capability.Audience, capability.Input)...)
		input := c.resolve(capability.Input)
		properties, _ := input["properties"].(Schema)
		required, _ := stringSlice(input["required"])
		for _, field := range sortedKeys(capability.InputPropertyAudience) {
			if _, exists := properties[field]; !exists || slices.Contains(required, field) {
				problems = append(problems, fmt.Sprintf("%s inputPropertyAudience needs an optional property %s", id, field))
			}
			targets := capability.InputPropertyAudience[field]
			if hasRepeat(targets) || slices.ContainsFunc(targets, func(target string) bool {
				return !slices.Contains(capability.Audience, target)
			}) {
				problems = append(problems, fmt.Sprintf("%s inputPropertyAudience.%s must name distinct targets in the audience", id, field))
			}
		}
		problems = append(problems, c.viewProblems(id, capability)...)
		schemas := []Schema{capability.Input, capability.Output, capability.State}
		for _, tag := range sortedKeys(capability.Failures) {
			schemas = append(schemas, capability.Failures[tag])
		}
		for _, schema := range schemas {
			if schema == nil {
				continue
			}
			for _, problem := range c.referenceProblems(schema) {
				problems = append(problems, fmt.Sprintf("%s %s", id, problem))
			}
		}
	}
	for _, entry := range c.events {
		id, event := entry.name, entry.value
		if c.capability(id) {
			problems = append(problems, fmt.Sprintf("%s is both a capability and an event", id))
		}
		problems = append(problems, c.entryProblems(id, event.Description, event.Audience, event.Input)...)
		if event.Payload != nil && c.resolve(event.Payload)["type"] != "object" {
			problems = append(problems, fmt.Sprintf("%s payload does not describe an object", id))
		}
		for _, schema := range []Schema{event.Input, event.Payload} {
			if schema == nil {
				continue
			}
			for _, problem := range c.referenceProblems(schema) {
				problems = append(problems, fmt.Sprintf("%s %s", id, problem))
			}
		}
	}
	return problems
}

func (c *Catalog) entryProblems(id, description string, audience []string, input Schema) []string {
	var problems []string
	if len(id) > 128 || !idPattern.MatchString(id) {
		problems = append(problems, fmt.Sprintf("the id %s is malformed", id))
	}
	if strings.TrimSpace(description) == "" {
		problems = append(problems, fmt.Sprintf("%s has no description", id))
	}
	if hasRepeat(audience) {
		problems = append(problems, fmt.Sprintf("%s repeats a target in its audience", id))
	}
	for _, target := range audience {
		if c.target(target) == nil {
			problems = append(problems, fmt.Sprintf("%s names the undeclared target %s", id, target))
		}
	}
	if input != nil && c.resolve(input)["type"] != "object" {
		problems = append(problems, fmt.Sprintf("%s input does not describe an object", id))
	}
	return problems
}

// Render returns the catalog as JSON text in canonical form, ready to write to acidcat.catalog.json. It fails when
// the catalog breaks a rule.
func (c *Catalog) Render() (string, error) {
	if problems := c.Validate(); len(problems) > 0 {
		return "", errors.New("the catalog does not conform:\n" + strings.Join(problems, "\n"))
	}
	document := map[string]any{"acidcat": "0.1"}
	if c.title != "" {
		document["title"] = c.title
	}
	if c.description != "" {
		document["description"] = c.description
	}

	targets := map[string]any{}
	for _, t := range c.targets {
		target := map[string]any{"surfaces": t.value.Surfaces}
		if t.value.Description != "" {
			target["description"] = t.value.Description
		}
		if t.value.Options != nil {
			target["options"] = t.value.Options
		}
		targets[t.name] = target
	}
	document["targets"] = targets
	if c.scopes != nil {
		document["scopes"] = c.scopes
	}

	if len(c.types) > 0 {
		types := map[string]any{}
		for _, t := range c.types {
			types[t.name] = t.value
		}
		document["$defs"] = types
	}

	capabilities := map[string]any{}
	for _, entry := range c.capabilities {
		capability := entry.value
		out := map[string]any{"description": capability.Description, "audience": orEmpty(capability.Audience)}
		if capability.Access != nil {
			out["access"] = capability.Access
		}
		for key, schema := range map[string]Schema{"input": capability.Input, "output": capability.Output, "state": capability.State} {
			if schema != nil {
				out[key] = schema
			}
		}
		if capability.Views != nil {
			views := map[string]any{}
			for name, view := range capability.Views {
				views[name] = Schema{"select": view.Select, "contentMediaType": view.ContentMediaType}
			}
			out["views"] = views
		}
		if len(capability.Failures) > 0 {
			out["failures"] = capability.Failures
		}
		if capability.ReadOnly {
			out["readOnly"] = true
		}
		if capability.Destructive != nil {
			out["destructive"] = *capability.Destructive
		}
		if capability.Idempotent != nil {
			out["idempotent"] = *capability.Idempotent
		}
		if len(capability.InputPropertyAudience) > 0 {
			fields := map[string]any{}
			for field, targets := range capability.InputPropertyAudience {
				fields[field] = orEmpty(targets)
			}
			out["inputPropertyAudience"] = fields
		}
		capabilities[entry.name] = out
	}
	document["capabilities"] = capabilities

	if len(c.events) > 0 {
		events := map[string]any{}
		for _, entry := range c.events {
			event := entry.value
			out := map[string]any{"description": event.Description, "audience": orEmpty(event.Audience)}
			if event.Access != nil {
				out["access"] = event.Access
			}
			for key, schema := range map[string]Schema{"input": event.Input, "payload": event.Payload} {
				if schema != nil {
					out[key] = schema
				}
			}
			events[entry.name] = out
		}
		document["events"] = events
	}

	return CanonicalText(document)
}

func (c *Catalog) target(name string) *Target {
	for i := range c.targets {
		if c.targets[i].name == name {
			return &c.targets[i].value
		}
	}
	return nil
}

func (c *Catalog) capability(id string) bool {
	for _, entry := range c.capabilities {
		if entry.name == id {
			return true
		}
	}
	return false
}

func (c *Catalog) typeNamed(name string) Schema {
	for _, t := range c.types {
		if t.name == name {
			return t.value
		}
	}
	return nil
}

func (c *Catalog) resolve(schema Schema) Schema {
	if reference, ok := schema["$ref"].(string); ok {
		if match := referencePattern.FindStringSubmatch(reference); match != nil {
			if t := c.typeNamed(match[1]); t != nil {
				return t
			}
		}
	}
	return schema
}

func (c *Catalog) referenceProblems(schema any) []string {
	var problems []string
	visit(schema, func(node map[string]any) {
		if _, ok := node["$defs"]; ok {
			problems = append(problems, "carries its own $defs; declare shared types with Type")
		}
		reference, ok := node["$ref"]
		if !ok {
			return
		}
		text, _ := reference.(string)
		match := referencePattern.FindStringSubmatch(text)
		if match == nil || c.typeNamed(match[1]) == nil {
			problems = append(problems, fmt.Sprintf("references %v, which is not a type", reference))
		}
	})
	return problems
}

func visit(value any, onObject func(map[string]any)) {
	switch v := value.(type) {
	case map[string]any:
		onObject(v)
		for _, key := range sortedKeys(v) {
			visit(v[key], onObject)
		}
	case []any:
		for _, item := range v {
			visit(item, onObject)
		}
	case []string, string, bool, nil, float64, int:
	}
}

// orEmpty returns the values, or an empty list when there are none, so that the catalog writes [] and not null.
func orEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func hasRepeat(values []string) bool {
	seen := map[string]bool{}
	for _, value := range values {
		if seen[value] {
			return true
		}
		seen[value] = true
	}
	return false
}
