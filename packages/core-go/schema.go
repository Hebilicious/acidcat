package acidcat

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf8"
	"unsafe"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/record"
	"github.com/santhosh-tekuri/jsonschema/v6"
)

type NoInput struct{}

type NoOutput struct{}

type NoPayload struct{}

type Nullable[T any] struct {
	Value T
	Valid bool
}

func Some[T any](v T) Nullable[T] {
	return Nullable[T]{Value: v, Valid: true}
}

func Null[T any]() Nullable[T] {
	return Nullable[T]{}
}

func (n Nullable[T]) MarshalJSON() ([]byte, error) {
	if !n.Valid {
		return []byte("null"), nil
	}
	return json.Marshal(n.Value)
}

func (n *Nullable[T]) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		var zero T
		n.Value = zero
		n.Valid = false
		return nil
	}
	var value T
	if err := json.Unmarshal(trimmed, &value); err != nil {
		return err
	}
	n.Value = value
	n.Valid = true
	return nil
}

type nullableSchemaMarker interface {
	acidCatNullableElem() reflect.Type
}

func (Nullable[T]) acidCatNullableElem() reflect.Type {
	return reflect.TypeFor[T]()
}

type SchemaProvider interface {
	AcidCatSchema() map[string]any
}

var (
	noInputType        = reflect.TypeFor[NoInput]()
	noOutputType       = reflect.TypeFor[NoOutput]()
	noPayloadType      = reflect.TypeFor[NoPayload]()
	noFailureType      = reflect.TypeFor[NoFailure]()
	schemaProviderType = reflect.TypeFor[SchemaProvider]()
	nullableMarkerType = reflect.TypeFor[nullableSchemaMarker]()
	rawMessageType     = reflect.TypeFor[json.RawMessage]()
)

func isNoInputType(t reflect.Type) bool {
	return t == noInputType
}

func isNoOutputType(t reflect.Type) bool {
	return t == noOutputType
}

func isNoPayloadType(t reflect.Type) bool {
	return t == noPayloadType
}

func isNoFailureType(t reflect.Type) bool {
	return t == noFailureType
}

func SchemaOf[T any]() (map[string]any, map[string]map[string]any) {
	t := reflect.TypeFor[T]()
	defs := map[string]map[string]any{}
	schema := reflectSchema(t, defs, map[reflect.Type]bool{}, true)
	tidySchema(schema)
	for _, def := range defs {
		tidySchema(def)
	}
	return schema, defs
}

func SchemaOfType(t reflect.Type) (map[string]any, map[string]map[string]any) {
	defs := map[string]map[string]any{}
	schema := reflectSchema(t, defs, map[reflect.Type]bool{}, true)
	tidySchema(schema)
	for _, def := range defs {
		tidySchema(def)
	}
	return schema, defs
}

func reflectSchema(t reflect.Type, defs map[string]map[string]any, visiting map[reflect.Type]bool, root bool) map[string]any {
	if t == nil {
		return map[string]any{}
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t == rawMessageType {
		return map[string]any{}
	}
	if t.Implements(schemaProviderType) {
		val := reflect.New(t).Elem().Interface().(SchemaProvider)
		return DeepCopyMap(val.AcidCatSchema())
	}
	if reflect.PointerTo(t).Implements(schemaProviderType) {
		val := reflect.New(t).Interface().(SchemaProvider)
		return DeepCopyMap(val.AcidCatSchema())
	}
	if t.Implements(nullableMarkerType) {
		marker := reflect.New(t).Elem().Interface().(nullableSchemaMarker)
		inner := reflectSchema(marker.acidCatNullableElem(), defs, visiting, false)
		if kind, ok := inner["type"].(string); ok {
			inner["type"] = []any{kind, "null"}
			return inner
		}
		return map[string]any{"anyOf": []any{inner, map[string]any{"type": "null"}}}
	}

	switch t.Kind() {
	case reflect.Bool:
		return map[string]any{"type": "boolean"}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return map[string]any{"type": "integer"}
	case reflect.Float32, reflect.Float64:
		return map[string]any{"type": "number"}
	case reflect.String:
		return map[string]any{"type": "string"}
	case reflect.Slice, reflect.Array:
		items := reflectSchema(t.Elem(), defs, visiting, false)
		return map[string]any{"type": "array", "items": items}
	case reflect.Map:
		if t.Key().Kind() == reflect.String {
			if t.Elem().Kind() == reflect.Interface {
				return map[string]any{"type": "object"}
			}
			return map[string]any{
				"type":                 "object",
				"additionalProperties": reflectSchema(t.Elem(), defs, visiting, false),
			}
		}
		return map[string]any{"type": "object"}
	case reflect.Interface:
		return map[string]any{}
	case reflect.Struct:
		return reflectStruct(t, defs, visiting, root)
	default:
		return map[string]any{}
	}
}

func reflectStruct(t reflect.Type, defs map[string]map[string]any, visiting map[reflect.Type]bool, root bool) map[string]any {
	named := t.Name() != "" && isTypeName(t.Name())
	if named && !root {
		if _, exists := defs[t.Name()]; exists || visiting[t] {
			return map[string]any{"$ref": "#/$defs/" + t.Name()}
		}
	}
	if visiting[t] {
		return map[string]any{"type": "object"}
	}
	visiting[t] = true
	defer delete(visiting, t)

	properties := map[string]any{}
	var required []any
	hasNoPropsTag := false

	for i := range t.NumField() {
		field := t.Field(i)
		if !field.IsExported() {
			continue
		}
		if field.Anonymous {
			embedded := field.Type
			for embedded.Kind() == reflect.Pointer {
				embedded = embedded.Elem()
			}
			if embedded.Kind() == reflect.Struct {
				sub := reflectStruct(embedded, defs, visiting, true)
				if subProps, ok := sub["properties"].(map[string]any); ok {
					for k, v := range subProps {
						properties[k] = v
					}
				}
				if subReq, ok := sub["required"].([]any); ok {
					required = append(required, subReq...)
				}
				continue
			}
		}

		jsonTag := field.Tag.Get("json")
		if jsonTag == "-" {
			continue
		}
		name := field.Name
		omitempty := false
		if jsonTag != "" {
			parts := strings.Split(jsonTag, ",")
			if parts[0] != "" {
				name = parts[0]
			}
			for _, opt := range parts[1:] {
				if opt == "omitempty" || opt == "omitzero" {
					omitempty = true
				}
			}
		}

		isPtr := field.Type.Kind() == reflect.Pointer
		propSchema := reflectSchema(field.Type, defs, visiting, false)

		tag := field.Tag.Get("acidcat")
		forceRequired := false
		if tag != "" {
			forceRequired, hasNoPropsTag = applyAcidCatTag(propSchema, tag, hasNoPropsTag)
		}

		properties[name] = propSchema
		if forceRequired || (!isPtr && !omitempty) {
			required = append(required, name)
		}
	}

	schema := map[string]any{
		"type": "object",
	}
	if len(properties) > 0 || hasNoPropsTag {
		schema["properties"] = properties
	}
	if len(required) > 0 {
		schema["required"] = required
	}
	if named {
		if !root {
			if _, exists := defs[t.Name()]; !exists {
				defs[t.Name()] = schema
			}
			return map[string]any{"$ref": "#/$defs/" + t.Name()}
		}
		schema["title"] = t.Name()
	}
	return schema
}

func applyAcidCatTag(schema map[string]any, tag string, hasNoProps bool) (bool, bool) {
	forceRequired := false
	for part := range strings.SplitSeq(tag, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		key, val, hasVal := strings.Cut(part, "=")
		key = strings.TrimSpace(key)
		val = strings.TrimSpace(val)
		switch key {
		case "required":
			forceRequired = true
		case "noProperties":
			hasNoProps = true
		case "min":
			if f, err := parseSchemaNumber(val); err == nil {
				schema["minimum"] = f
			}
		case "max":
			if f, err := parseSchemaNumber(val); err == nil {
				schema["maximum"] = f
			}
		case "exclusiveMin":
			if f, err := parseSchemaNumber(val); err == nil {
				schema["exclusiveMinimum"] = f
			}
		case "exclusiveMax":
			if f, err := parseSchemaNumber(val); err == nil {
				schema["exclusiveMaximum"] = f
			}
		case "multipleOf":
			if f, err := parseSchemaNumber(val); err == nil {
				schema["multipleOf"] = f
			}
		case "minLength":
			if n, err := strconv.Atoi(val); err == nil {
				schema["minLength"] = float64(n)
			}
		case "maxLength":
			if n, err := strconv.Atoi(val); err == nil {
				schema["maxLength"] = float64(n)
			}
		case "minItems":
			if n, err := strconv.Atoi(val); err == nil {
				schema["minItems"] = float64(n)
			}
		case "maxItems":
			if n, err := strconv.Atoi(val); err == nil {
				schema["maxItems"] = float64(n)
			}
		case "uniqueItems":
			schema["uniqueItems"] = true
		case "pattern":
			if hasVal {
				schema["pattern"] = val
			}
		case "format":
			if hasVal {
				schema["format"] = val
			}
		case "mediaType", "contentMediaType":
			if hasVal {
				schema["contentMediaType"] = val
			}
		case "encoding", "contentEncoding":
			if hasVal {
				schema["contentEncoding"] = val
			}
		case "mcpHeader", "x-mcp-header":
			if hasVal {
				schema["x-mcp-header"] = val
			}
		case "description":
			if hasVal {
				schema["description"] = val
			}
		case "title":
			if hasVal {
				schema["title"] = val
			}
		case "enum":
			if hasVal {
				items := strings.Split(val, "|")
				vals := make([]any, len(items))
				for i, item := range items {
					vals[i] = item
				}
				schema["enum"] = vals
			}
		case "const":
			if hasVal {
				schema["const"] = val
			}
		case "itemMin":
			if items, ok := schema["items"].(map[string]any); ok {
				if f, err := parseSchemaNumber(val); err == nil {
					items["minimum"] = f
				}
			}
		case "itemMax":
			if items, ok := schema["items"].(map[string]any); ok {
				if f, err := parseSchemaNumber(val); err == nil {
					items["maximum"] = f
				}
			}
		}
	}
	return forceRequired, hasNoProps
}

func parseSchemaNumber(s string) (any, error) {
	if i, err := strconv.ParseInt(s, 10, 64); err == nil {
		return float64(i), nil
	}
	return strconv.ParseFloat(s, 64)
}

func tidySchema(schema any) {
	switch node := schema.(type) {
	case map[string]any:
		if kind, ok := node["type"].(string); ok && (kind == "integer" || kind == "number") {
			delete(node, "format")
		}
		for _, v := range node {
			tidySchema(v)
		}
	case []any:
		for _, item := range node {
			tidySchema(item)
		}
	}
}

func isTypeName(name string) bool {
	if len(name) == 0 {
		return false
	}
	first := name[0]
	if !((first >= 'A' && first <= 'Z') || (first >= 'a' && first <= 'z')) {
		return false
	}
	for i := 1; i < len(name); i++ {
		c := name[i]
		if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_') {
			return false
		}
	}
	return true
}

func ReferenceName(schema any) (string, bool) {
	obj, ok := schema.(map[string]any)
	if !ok {
		return "", false
	}
	ref, ok := obj["$ref"].(string)
	if !ok {
		return "", false
	}
	name, found := strings.CutPrefix(ref, "#/$defs/")
	return name, found
}

func Resolve(schema map[string]any, types map[string]map[string]any) map[string]any {
	current := schema
	for range 32 {
		name, ok := ReferenceName(current)
		if !ok {
			return current
		}
		target, exists := types[name]
		if !exists {
			return current
		}
		current = target
	}
	return current
}

func TypesUsedBy(schema any, types map[string]map[string]any) map[string]map[string]any {
	used := map[string]map[string]any{}
	var collect func(node any)
	collect = func(node any) {
		switch v := node.(type) {
		case map[string]any:
			if name, ok := ReferenceName(v); ok {
				if found, exists := types[name]; exists {
					if _, already := used[name]; !already {
						used[name] = DeepCopyMap(found)
						collect(found)
					}
				}
			}
			for _, val := range v {
				collect(val)
			}
		case []any:
			for _, item := range v {
				collect(item)
			}
		}
	}
	collect(schema)
	return used
}

func Bundle(schema map[string]any, types map[string]map[string]any) map[string]any {
	var base map[string]any
	if len(schema) == 1 {
		base = DeepCopyMap(Resolve(schema, types))
	} else {
		base = DeepCopyMap(schema)
	}
	used := TypesUsedBy(base, types)
	if len(used) == 0 {
		return base
	}
	defs := make(map[string]any, len(used))
	for k, v := range used {
		defs[k] = v
	}
	base["$defs"] = defs
	return base
}

func CLIInputSchema(schema map[string]any, types map[string]map[string]any) map[string]any {
	return Bundle(Resolve(schema, types), types)
}

func WithoutProperties(input map[string]any, names []string) map[string]any {
	schema := DeepCopyMap(input)
	props, ok := schema["properties"].(map[string]any)
	if !ok || len(names) == 0 {
		return schema
	}
	for _, name := range names {
		delete(props, name)
	}
	if required, ok := schema["required"].([]any); ok {
		kept := slices.DeleteFunc(required, func(item any) bool {
			name, _ := item.(string)
			return slices.Contains(names, name)
		})
		if len(kept) == 0 {
			delete(schema, "required")
		} else {
			schema["required"] = kept
		}
	}
	return schema
}

func hiddenInputFields[T any](fields map[string]T, target string) []string {
	var hidden []string
	for field, audience := range fields {
		if !audienceContains(audience, target) {
			hidden = append(hidden, field)
		}
	}
	return hidden
}

func projectInput(entry map[string]any, target string, types map[string]map[string]any) {
	fields, _ := entry["inputPropertyAudience"].(map[string]any)
	delete(entry, "inputPropertyAudience")
	hidden := hiddenInputFields(fields, target)
	if len(hidden) > 0 {
		schema, _ := entry["input"].(map[string]any)
		input := WithoutProperties(Resolve(schema, types), hidden)
		if description, ok := schema["description"].(string); ok {
			input["description"] = description
		}
		entry["input"] = input
	}
}

func TargetCatalog(doc map[string]any, target string) map[string]any {
	types := map[string]map[string]any{}
	if rawDefs, ok := doc["$defs"].(map[string]any); ok {
		for k, v := range rawDefs {
			if m, ok := v.(map[string]any); ok {
				types[k] = m
			}
		}
	}
	used := map[string]map[string]any{}

	filterEntries := func(member string, schemasOf func(map[string]any) []any) map[string]any {
		kept := map[string]any{}
		entries, ok := doc[member].(map[string]any)
		if !ok {
			return kept
		}
		for id, rawEntry := range entries {
			entry, ok := rawEntry.(map[string]any)
			if !ok {
				continue
			}
			if !audienceContains(entry["audience"], target) {
				continue
			}
			copied := DeepCopyMap(entry)
			copied["audience"] = []any{target}
			if member == "capabilities" {
				projectInput(copied, target, types)
			}
			for _, s := range schemasOf(copied) {
				for name, def := range TypesUsedBy(s, types) {
					used[name] = def
				}
			}
			kept[id] = copied
		}
		return kept
	}

	capabilities := filterEntries("capabilities", func(cap map[string]any) []any {
		var list []any
		for _, key := range []string{"input", "output", "state"} {
			if s, ok := cap[key]; ok {
				list = append(list, s)
			}
		}
		if failures, ok := cap["failures"].(map[string]any); ok {
			for _, s := range failures {
				list = append(list, s)
			}
		}
		return list
	})

	events := filterEntries("events", func(ev map[string]any) []any {
		var list []any
		for _, key := range []string{"input", "payload"} {
			if s, ok := ev[key]; ok {
				list = append(list, s)
			}
		}
		return list
	})

	filtered := map[string]any{}
	for key, val := range doc {
		switch key {
		case "targets":
			targets := map[string]any{}
			if allTargets, ok := val.(map[string]any); ok {
				if declared, exists := allTargets[target]; exists {
					targets[target] = DeepCopy(declared)
				}
			}
			filtered["targets"] = targets
		case "$defs", "events", "capabilities":
		default:
			filtered[key] = DeepCopy(val)
		}
	}
	if len(used) > 0 {
		defs := make(map[string]any, len(used))
		for k, v := range used {
			defs[k] = v
		}
		filtered["$defs"] = defs
	}
	filtered["capabilities"] = capabilities
	if len(events) > 0 {
		filtered["events"] = events
	}
	return filtered
}

func audienceContains(raw any, target string) bool {
	switch list := raw.(type) {
	case []any:
		for _, item := range list {
			if s, ok := item.(string); ok && s == target {
				return true
			}
		}
	case []string:
		for _, s := range list {
			if s == target {
				return true
			}
		}
	}
	return false
}

type Validator struct {
	compiled   *jsonschema.Schema
	accept     resultTest
	acceptNode *resultNode
}

func NewValidator(schema map[string]any, types map[string]map[string]any) (*Validator, error) {
	return buildValidator(schema, types, false)
}

func buildValidator(schema map[string]any, types map[string]map[string]any, result bool) (*Validator, error) {
	bundled := DeepCopyMap(schema)
	used := TypesUsedBy(schema, types)
	if len(used) > 0 {
		defs := make(map[string]any, len(used))
		for k, v := range used {
			defs[k] = v
		}
		bundled["$defs"] = defs
	}
	// Normalize through JSON so numbers/slices match what jsonschema expects.
	normalized, err := normalizeSchemaValue(bundled)
	if err != nil {
		return nil, err
	}
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	const resourceURL = "acidcat://schema.json"
	if err := compiler.AddResource(resourceURL, normalized); err != nil {
		return nil, err
	}
	compiled, err := compiler.Compile(resourceURL)
	if err != nil {
		return nil, err
	}
	if !result {
		return &Validator{compiled: compiled}, nil
	}
	root, _ := normalized.(map[string]any)
	defs, _ := root["$defs"].(map[string]any)
	node := buildResultNode(root, defs, map[string]*resultNode{})
	var accept resultTest
	if node != nil {
		accept = node.check
	}
	return &Validator{compiled: compiled, accept: accept, acceptNode: node}, nil
}

func (v *Validator) compilePtrFields(t reflect.Type) ([]ptrField, bool) {
	if v == nil || v.acceptNode == nil || v.acceptNode.compileFields == nil {
		return nil, false
	}
	return v.acceptNode.compileFields(t, 0, false, true)
}

type resultTest func(reflect.Value) bool

type ptrCheckKind uint8

const (
	ptrCheckCustom ptrCheckKind = iota
	ptrCheckUTF8
	ptrCheckUTF8Min
	ptrCheckEnum
	ptrCheckFloat
	ptrCheckIntFloat
	ptrCheckNotNil
)

type ptrField struct {
	offset   uintptr
	kind     ptrCheckKind
	ptr      bool
	required bool
	minLen   int
	values   []string
	custom   func(unsafe.Pointer) bool
}

func runPtrFields(fields []ptrField, base unsafe.Pointer) bool {
	for i := range fields {
		f := &fields[i]
		p := unsafe.Add(base, f.offset)
		if f.ptr {
			p = *(*unsafe.Pointer)(p)
			if p == nil {
				if f.required {
					return false
				}
				continue
			}
		}
		switch f.kind {
		case ptrCheckNotNil:
		case ptrCheckUTF8:
			if !utf8.ValidString(*(*string)(p)) {
				return false
			}
		case ptrCheckUTF8Min:
			if !validUTF8Min(*(*string)(p), f.minLen) {
				return false
			}
		case ptrCheckEnum:
			if !slices.Contains(f.values, *(*string)(p)) {
				return false
			}
		case ptrCheckFloat:
			x := *(*float64)(p)
			if math.IsNaN(x) || math.IsInf(x, 0) {
				return false
			}
		case ptrCheckIntFloat:
			x := *(*float64)(p)
			if math.IsNaN(x) || math.IsInf(x, 0) || x != math.Trunc(x) {
				return false
			}
		default:
			if !f.custom(p) {
				return false
			}
		}
	}
	return true
}

type resultNode struct {
	check         resultTest
	compileFields func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool)
}

func validUTF8Min(s string, minLen int) bool {
	if minLen <= 1 {
		return len(s) >= minLen && utf8.ValidString(s)
	}
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return utf8.ValidString(s) && utf8.RuneCountInString(s) >= minLen
		}
	}
	return len(s) >= minLen
}

func resultCheck(schema, defs map[string]any, refs map[string]*resultNode) resultTest {
	node := buildResultNode(schema, defs, refs)
	if node == nil {
		return nil
	}
	return node.check
}

func buildResultNode(schema, defs map[string]any, refs map[string]*resultNode) *resultNode {
	if name, ok := ReferenceName(schema); ok && (len(schema) == 1 || len(schema) == 2 && schema["$defs"] != nil) {
		if !isTypeName(name) {
			return nil
		}
		if node, seen := refs[name]; seen {
			return node
		}
		refs[name] = nil
		child, _ := defs[name].(map[string]any)
		refs[name] = buildResultNode(child, defs, refs)
		return refs[name]
	}
	if schema["type"] == "array" {
		for k := range schema {
			switch k {
			case "type", "items", "$defs", "minItems", "maxItems":
			default:
				return nil
			}
		}
		items, _ := schema["items"].(map[string]any)
		elemNode := buildResultNode(items, defs, refs)
		if elemNode == nil {
			return nil
		}
		minLen, maxLen := 0, math.MaxInt
		for k, dst := range map[string]*int{"minItems": &minLen, "maxItems": &maxLen} {
			if raw, ok := schema[k]; ok {
				n, err := strconv.Atoi(fmt.Sprint(raw))
				if err != nil {
					return nil
				}
				*dst = n
			}
		}
		type slicePlan struct {
			typ        reflect.Type
			elemSize   uintptr
			elemFields []ptrField
			direct     bool
		}
		var firstSlice atomic.Pointer[slicePlan]
		var otherSlices sync.Map
		slicePlanFor := func(t reflect.Type) *slicePlan {
			cur := firstSlice.Load()
			if cur != nil {
				if cur.typ == t {
					return cur
				}
				if p, ok := otherSlices.Load(t); ok {
					return p.(*slicePlan)
				}
			}
			et := t.Elem()
			ef, ok := elemNode.compileFields(et, 0, false, true)
			compiled := &slicePlan{typ: t, elemSize: et.Size(), elemFields: ef, direct: ok}
			if cur != nil || !firstSlice.CompareAndSwap(nil, compiled) {
				otherSlices.Store(t, compiled)
			}
			return compiled
		}
		checkSlice := func(v reflect.Value) bool {
			if v.Kind() != reflect.Slice || v.IsNil() || v.Len() < minLen || v.Len() > maxLen {
				return false
			}
			n := v.Len()
			if n == 0 {
				return true
			}
			plan := slicePlanFor(v.Type())
			if plan.direct {
				if len(plan.elemFields) == 0 {
					return true
				}
				base := v.UnsafePointer()
				stride := plan.elemSize
				for i := range n {
					if !runPtrFields(plan.elemFields, unsafe.Add(base, uintptr(i)*stride)) {
						return false
					}
				}
				return true
			}
			for i := range n {
				x := v.Index(i)
				if x.Kind() == reflect.Interface {
					x = x.Elem()
				}
				if !elemNode.check(x) {
					return false
				}
			}
			return true
		}
		return &resultNode{
			check: checkSlice,
			compileFields: func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool) {
				if t.Kind() != reflect.Slice {
					return nil, false
				}
				plan := slicePlanFor(t)
				if !plan.direct {
					return nil, false
				}
				stride := plan.elemSize
				ef := plan.elemFields
				fn := func(p unsafe.Pointer) bool {
					s := reflect.NewAt(t, p).Elem()
					if s.IsNil() {
						return false
					}
					n := s.Len()
					if n < minLen || n > maxLen {
						return false
					}
					if n == 0 || len(ef) == 0 {
						return true
					}
					base := s.UnsafePointer()
					for i := range n {
						if !runPtrFields(ef, unsafe.Add(base, uintptr(i)*stride)) {
							return false
						}
					}
					return true
				}
				return []ptrField{{offset: baseOffset, kind: ptrCheckCustom, ptr: isPtr, required: required, custom: fn}}, true
			},
		}
	}
	if schema["type"] == "string" && len(schema) == 2 {
		if raw, ok := schema["minLength"]; ok {
			n, err := strconv.Atoi(fmt.Sprint(raw))
			if err != nil {
				return nil
			}
			return &resultNode{
				check: func(v reflect.Value) bool {
					return v.Kind() == reflect.String && validUTF8Min(v.String(), n)
				},
				compileFields: func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool) {
					if t.Kind() != reflect.String {
						return nil, false
					}
					return []ptrField{{offset: baseOffset, kind: ptrCheckUTF8Min, ptr: isPtr, required: required, minLen: n}}, true
				},
			}
		}
		if enum, ok := schema["enum"].([]any); ok {
			values := make([]string, 0, len(enum))
			for _, item := range enum {
				if value, ok := item.(string); ok {
					values = append(values, value)
				}
			}
			return &resultNode{
				check: func(v reflect.Value) bool {
					return v.Kind() == reflect.String && slices.Contains(values, v.String())
				},
				compileFields: func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool) {
					if t.Kind() != reflect.String {
						return nil, false
					}
					return []ptrField{{offset: baseOffset, kind: ptrCheckEnum, ptr: isPtr, required: required, values: values}}, true
				},
			}
		}
	}
	if len(schema) == 1 {
		switch schema["type"] {
		case "boolean":
			return &resultNode{
				check: func(v reflect.Value) bool { return v.Kind() == reflect.Bool },
				compileFields: func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool) {
					if t.Kind() != reflect.Bool {
						return nil, false
					}
					if isPtr && required {
						return []ptrField{{offset: baseOffset, kind: ptrCheckNotNil, ptr: true, required: true}}, true
					}
					return nil, true
				},
			}
		case "string":
			return &resultNode{
				check: func(v reflect.Value) bool { return v.Kind() == reflect.String && utf8.ValidString(v.String()) },
				compileFields: func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool) {
					if t.Kind() != reflect.String {
						return nil, false
					}
					return []ptrField{{offset: baseOffset, kind: ptrCheckUTF8, ptr: isPtr, required: required}}, true
				},
			}
		case "number", "integer":
			integer := schema["type"] == "integer"
			kind := ptrCheckFloat
			if integer {
				kind = ptrCheckIntFloat
			}
			return &resultNode{
				check: func(v reflect.Value) bool {
					if v.Kind() >= reflect.Int && v.Kind() <= reflect.Int64 {
						return true
					}
					if v.Kind() != reflect.Float64 {
						return false
					}
					x := v.Float()
					return !math.IsNaN(x) && !math.IsInf(x, 0) && (!integer || x == math.Trunc(x))
				},
				compileFields: func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool) {
					if t.Kind() >= reflect.Int && t.Kind() <= reflect.Int64 {
						if isPtr && required {
							return []ptrField{{offset: baseOffset, kind: ptrCheckNotNil, ptr: true, required: true}}, true
						}
						return nil, true
					}
					if t.Kind() != reflect.Float64 {
						return nil, false
					}
					return []ptrField{{offset: baseOffset, kind: kind, ptr: isPtr, required: required}}, true
				},
			}
		}
	}
	if schema["type"] != "object" {
		return nil
	}
	closed := false
	for k := range schema {
		switch k {
		case "additionalProperties":
			allow, ok := schema[k].(bool)
			if !ok {
				return nil
			}
			closed = !allow
		case "title", "type", "properties", "required", "$defs":
		default:
			return nil
		}
	}
	properties, _ := schema["properties"].(map[string]any)
	required, _ := schema["required"].([]any)
	for _, key := range required {
		name, ok := key.(string)
		if !ok || properties[name] == nil {
			return nil
		}
	}
	type property struct {
		name     string
		required bool
		node     *resultNode
	}
	fields := make([]property, 0, len(properties))
	for name, raw := range properties {
		child, _ := raw.(map[string]any)
		node := buildResultNode(child, defs, refs)
		if node == nil {
			return nil
		}
		fields = append(fields, property{name, slices.Contains(required, any(name)), node})
	}
	type structField struct {
		index    int
		required bool
		accept   resultTest
	}
	type structPlan struct {
		typ       reflect.Type
		fields    []structField
		ptrFields []ptrField
		ptrOK     bool
	}
	var first atomic.Pointer[structPlan]
	var others sync.Map
	planFor := func(t reflect.Type) *structPlan {
		current := first.Load()
		if current != nil {
			if current.typ == t {
				return current
			}
			if plan, ok := others.Load(t); ok {
				return plan.(*structPlan)
			}
		}
		index := record.Fields(t)
		if index == nil {
			return nil
		}
		plan := make([]structField, 0, len(fields))
		ptrFields := make([]ptrField, 0, len(fields))
		ptrOK := true
		for _, f := range fields {
			if i, present := index[f.name]; present {
				plan = append(plan, structField{i, f.required, f.node.check})
				if ptrOK {
					sf := t.Field(i)
					ft := sf.Type
					isPtr := ft.Kind() == reflect.Pointer
					if isPtr {
						ft = ft.Elem()
					}
					pf, ok := f.node.compileFields(ft, sf.Offset, isPtr, f.required)
					if !ok {
						ptrOK = false
					} else {
						ptrFields = append(ptrFields, pf...)
					}
				}
			} else if f.required {
				return nil
			}
		}
		if closed && len(plan) != len(index) {
			return nil
		}

		compiled := &structPlan{t, plan, ptrFields, ptrOK}
		if current != nil || !first.CompareAndSwap(nil, compiled) {
			others.Store(t, compiled)
		}
		return compiled
	}
	return &resultNode{
		check: func(v reflect.Value) bool {
			if v.Kind() == reflect.Struct {
				plan := planFor(v.Type())
				if plan == nil {
					return false
				}
				if plan.ptrOK && v.CanAddr() {
					return runPtrFields(plan.ptrFields, v.Addr().UnsafePointer())
				}
				for _, f := range plan.fields {
					x := v.Field(f.index)
					if x.Kind() == reflect.Pointer {
						if x.IsNil() {
							if f.required {
								return false
							}
							continue
						}
						x = x.Elem()
					}
					if !f.accept(x) {
						return false
					}
				}
				return true
			}
			if v.Kind() != reflect.Map {
				return false
			}
			obj, _ := v.Interface().(map[string]any)
			if obj == nil {
				return false
			}
			count := 0
			for _, f := range fields {
				x, present := obj[f.name]
				if !present && !f.required {
					continue
				}
				if !present || !f.node.check(reflect.ValueOf(x)) {
					return false
				}
				count++
			}
			return !closed || count == len(obj)
		},
		compileFields: func(t reflect.Type, baseOffset uintptr, isPtr, required bool) ([]ptrField, bool) {
			if t.Kind() != reflect.Struct {
				return nil, false
			}
			plan := planFor(t)
			if plan == nil || !plan.ptrOK {
				return nil, false
			}
			if !isPtr {
				if len(plan.ptrFields) == 0 {
					return nil, true
				}
				out := make([]ptrField, len(plan.ptrFields))
				for i, f := range plan.ptrFields {
					f.offset += baseOffset
					out[i] = f
				}
				return out, true
			}
			if len(plan.ptrFields) == 0 {
				if required {
					return []ptrField{{offset: baseOffset, kind: ptrCheckNotNil, ptr: true, required: true}}, true
				}
				return nil, true
			}
			sub := plan.ptrFields
			return []ptrField{{
				offset:   baseOffset,
				kind:     ptrCheckCustom,
				ptr:      true,
				required: required,
				custom:   func(p unsafe.Pointer) bool { return runPtrFields(sub, p) },
			}}, true
		},
	}
}

type failureValidator struct {
	validator   *Validator
	declaresTag bool
}

func (v *failureValidator) Issues(failure any) string {
	if v == nil || v.validator == nil {
		return ""
	}
	if v.declaresTag {
		return v.validator.Issues(failure)
	}
	obj, ok := failure.(map[string]any)
	if !ok {
		return v.validator.Issues(failure)
	}
	stripped := make(map[string]any, len(obj))
	for k, val := range obj {
		if k != "_tag" {
			stripped[k] = val
		}
	}
	return v.validator.Issues(stripped)
}

func schemaDeclaresTag(schema any, types map[string]map[string]any) bool {
	seen := map[string]bool{}
	var check func(any) bool
	check = func(node any) bool {
		obj, ok := node.(map[string]any)
		if !ok {
			return false
		}
		if name, isRef := ReferenceName(obj); isRef && !seen[name] {
			seen[name] = true
			if def, exists := types[name]; exists && check(def) {
				return true
			}
		}
		if props, ok := obj["properties"].(map[string]any); ok {
			if _, hasTag := props["_tag"]; hasTag {
				return true
			}
		}
		if audienceContains(obj["required"], "_tag") {
			return true
		}
		for _, keyword := range []string{"allOf", "anyOf", "oneOf"} {
			if members, ok := obj[keyword].([]any); ok {
				for _, member := range members {
					if check(member) {
						return true
					}
				}
			}
		}
		return false
	}
	return check(schema)
}

func normalizeSchemaValue(value any) (any, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var out any
	if err := dec.Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

func (v *Validator) Issues(value any) string {
	if v == nil || v.compiled == nil {
		return ""
	}
	if v.accept != nil && v.accept(reflect.ValueOf(value)) {
		return ""
	}
	return v.validate(value)
}

func (v *Validator) validate(value any) string {
	err := v.compiled.Validate(value)
	if err == nil {
		return ""
	}
	verr, ok := err.(*jsonschema.ValidationError)
	if !ok {
		return "input: " + err.Error()
	}
	var issues []string
	collectValidationIssues(verr, &issues)
	if len(issues) == 0 {
		return "input: " + verr.Error()
	}
	return strings.Join(issues, "; ")
}

func collectValidationIssues(err *jsonschema.ValidationError, issues *[]string) {
	if len(err.Causes) == 0 {
		path := "input"
		if len(err.InstanceLocation) > 0 {
			path = "/" + strings.Join(err.InstanceLocation, "/")
		}
		msg := err.Error()
		if err.ErrorKind != nil {
			msg = fmt.Sprintf("%v", err.ErrorKind)
		}
		*issues = append(*issues, fmt.Sprintf("%s: %s", path, msg))
		return
	}
	for _, cause := range err.Causes {
		collectValidationIssues(cause, issues)
	}
}

func Decode(value any, dst any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, dst); err == nil {
		return nil
	}
	converted := WholeNumbersAsIntegers(value)
	raw2, err := json.Marshal(converted)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw2, dst)
}

func WholeNumbersAsIntegers(value any) any {
	const i64End = 9223372036854775808.0
	const u64End = 18446744073709551616.0
	switch v := value.(type) {
	case float64:
		if !math.IsNaN(v) && !math.IsInf(v, 0) && math.Trunc(v) == v {
			if v >= -i64End && v < i64End {
				return int64(v)
			}
			if v >= 0 && v < u64End {
				return uint64(v)
			}
		}
		return v
	case json.Number:
		if i, err := v.Int64(); err == nil {
			return i
		}
		if f, err := v.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && math.Trunc(f) == f {
			if f >= -i64End && f < i64End {
				return int64(f)
			}
			if f >= 0 && f < u64End {
				return uint64(f)
			}
		}
		return v
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = WholeNumbersAsIntegers(item)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, item := range v {
			out[k] = WholeNumbersAsIntegers(item)
		}
		return out
	default:
		return value
	}
}

func toJSONValue(value any) (any, error) {
	if value == nil {
		return nil, nil
	}
	if _, ok := value.(NoOutput); ok {
		return nil, nil
	}
	if _, ok := value.(*NoOutput); ok {
		return nil, nil
	}
	if _, ok := value.(NoPayload); ok {
		return map[string]any{}, nil
	}
	if _, ok := value.(*NoPayload); ok {
		return map[string]any{}, nil
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func mustToJSONValue(value any) any {
	out, err := toJSONValue(value)
	if err != nil {
		return nil
	}
	return out
}

func failureToJSONValue(value any) (any, error) {
	raw, err := toJSONValue(value)
	if err != nil {
		return nil, err
	}
	if tagged, ok := value.(Failure); ok && tagged.FailureTag() != "" {
		obj, ok := raw.(map[string]any)
		if !ok {
			obj = map[string]any{}
		}
		obj["_tag"] = tagged.FailureTag()
		return obj, nil
	}
	return raw, nil
}

func DeepCopy(value any) any {
	switch v := value.(type) {
	case map[string]any:
		return DeepCopyMap(v)
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = DeepCopy(item)
		}
		return out
	case []string:
		out := make([]string, len(v))
		copy(out, v)
		return out
	default:
		return value
	}
}

func DeepCopyMap(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = DeepCopy(v)
	}
	return out
}

func JSONEqual(a, b any) bool {
	ab, errA := json.Marshal(a)
	bb, errB := json.Marshal(b)
	if errA != nil || errB != nil {
		return false
	}
	return bytes.Equal(ab, bb)
}
