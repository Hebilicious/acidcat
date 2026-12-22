package cli

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

func loadTestJSON(t *testing.T, relParts ...string) map[string]any {
	t.Helper()
	path := filepath.Join(append([]string{"..", ".."}, relParts...)...)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("unmarshal %s: %v", path, err)
	}
	return out
}

func asStrings(t *testing.T, v any) []string {
	t.Helper()
	arr, ok := v.([]any)
	if !ok {
		t.Fatalf("expected []any, got %T", v)
	}
	out := make([]string, len(arr))
	for i, item := range arr {
		s, ok := item.(string)
		if !ok {
			t.Fatalf("expected string at %d, got %T", i, item)
		}
		out[i] = s
	}
	return out
}

func asForm(t *testing.T, v any) OutputForm {
	t.Helper()
	switch v {
	case "human":
		return OutputFormHuman
	case "json":
		return OutputFormJSON
	default:
		t.Fatalf("unexpected form %v", v)
		return ""
	}
}

func addFlagToOutput(t *testing.T, out *CLIOutput, flag map[string]any) *CLIOutput {
	t.Helper()
	names := asStrings(t, flag["names"])
	if rawValues, ok := flag["values"].([]any); ok {
		values := make([]OutputValue, len(rawValues))
		for i, rawPair := range rawValues {
			pair := rawPair.([]any)
			values[i] = OutputValue{
				Value: pair[0].(string),
				Form:  asForm(t, pair[1]),
			}
		}
		return out.Values(names, values)
	}
	return out.Switch(names, asForm(t, flag["form"]))
}

func outputFromFlags(t *testing.T, rawFlags any) *CLIOutput {
	t.Helper()
	out := NewCLIOutput()
	for _, rawFlag := range rawFlags.([]any) {
		addFlagToOutput(t, out, rawFlag.(map[string]any))
	}
	return out
}

func envFromCase(c map[string]any) func(string) (string, bool) {
	envMap, _ := c["env"].(map[string]any)
	return func(name string) (string, bool) {
		raw, exists := envMap[name]
		if !exists || raw == nil {
			return "", false
		}
		s, ok := raw.(string)
		return s, ok
	}
}

func TestCLIOutputModelCases(t *testing.T) {
	cases := loadTestJSON(t, "shared-ts", "test", "fixtures", "cli-output-cases.json")

	t.Run("auto", func(t *testing.T) {
		list := cases["auto"].([]any)
		if len(list) == 0 {
			t.Fatal("empty auto cases")
		}
		for i, raw := range list {
			c := raw.(map[string]any)
			isTerm, _ := c["isTerminal"].(bool)
			actual := OutputFormFromEnv(isTerm, envFromCase(c))
			expected := asForm(t, c["form"])
			if actual != expected {
				t.Fatalf("case %d (%v): got %q, want %q", i, c, actual, expected)
			}
		}
	})

	t.Run("problems", func(t *testing.T) {
		prob := cases["problems"].(map[string]any)
		rawOthers := prob["others"].([]any)
		others := make([]FlagOwner, len(rawOthers))
		for i, raw := range rawOthers {
			pair := asStrings(t, raw)
			others[i] = FlagOwner{Name: pair[0], Description: pair[1]}
		}
		for i, raw := range prob["cases"].([]any) {
			c := raw.(map[string]any)
			out := outputFromFlags(t, c["flags"])
			actual := out.Problems(others)
			if actual == nil {
				actual = []string{}
			}
			expected := asStrings(t, c["messages"])
			if !reflect.DeepEqual(actual, expected) {
				t.Fatalf("case %d (%v):\n got: %#v\nwant: %#v", i, c, actual, expected)
			}
		}
	})

	t.Run("choices", func(t *testing.T) {
		choices := cases["choices"].(map[string]any)
		out := outputFromFlags(t, choices["flags"])
		for i, raw := range choices["cases"].([]any) {
			c := raw.(map[string]any)
			form, hasForm, rest, errMsg := out.Choose(asStrings(t, c["args"]))
			if expErr, ok := c["error"].(string); ok {
				if errMsg != expErr {
					t.Fatalf("case %d (%v): got err %q, want %q", i, c, errMsg, expErr)
				}
				continue
			}
			if errMsg != "" {
				t.Fatalf("case %d (%v): unexpected err %q", i, c, errMsg)
			}
			expFormRaw := c["form"]
			if expFormRaw == nil {
				if hasForm {
					t.Fatalf("case %d (%v): got form %q, want none", i, c, form)
				}
			} else {
				expForm := asForm(t, expFormRaw)
				if !hasForm || form != expForm {
					t.Fatalf("case %d (%v): got form (%q, %v), want %q", i, c, form, hasForm, expForm)
				}
			}
			expRest := asStrings(t, c["rest"])
			if !reflect.DeepEqual(rest, expRest) {
				t.Fatalf("case %d (%v): got rest %#v, want %#v", i, c, rest, expRest)
			}
		}
	})

	t.Run("decisions", func(t *testing.T) {
		decisions := cases["decisions"].(map[string]any)
		flags := decisions["flags"]
		for i, raw := range decisions["cases"].([]any) {
			c := raw.(map[string]any)
			def := OutputDefaultJSON
			if c["default"] == "auto" {
				def = OutputDefaultAuto
			}
			out := outputFromFlags(t, flags).DefaultForm(def)
			isTerm, _ := c["isTerminal"].(bool)
			form, rest, code, errMsg := out.Decide(asStrings(t, c["args"]), func() OutputForm {
				return OutputFormFromEnv(isTerm, envFromCase(c))
			})
			if expErr, ok := c["error"].(string); ok {
				expCode := int(c["exitCode"].(float64))
				if errMsg != expErr || code != expCode {
					t.Fatalf("case %d (%v): got (%d, %q), want (%d, %q)", i, c, code, errMsg, expCode, expErr)
				}
				continue
			}
			if errMsg != "" {
				t.Fatalf("case %d (%v): unexpected err (%d, %q)", i, c, code, errMsg)
			}
			if form != asForm(t, c["form"]) {
				t.Fatalf("case %d (%v): got form %q, want %q", i, c, form, c["form"])
			}
			if !reflect.DeepEqual(rest, asStrings(t, c["rest"])) {
				t.Fatalf("case %d (%v): got rest %#v, want %#v", i, c, rest, c["rest"])
			}
		}
	})

	t.Run("help", func(t *testing.T) {
		for i, raw := range cases["help"].([]any) {
			c := raw.(map[string]any)
			out := addFlagToOutput(t, NewCLIOutput(), c["flag"].(map[string]any))
			got := out.HelpLines()
			want := []string{c["line"].(string)}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("case %d (%v): got %#v, want %#v", i, c, got, want)
			}
		}
	})

	t.Run("results", func(t *testing.T) {
		for i, raw := range cases["results"].([]any) {
			c := raw.(map[string]any)
			var outcome acidcat.Outcome
			switch c["end"] {
			case "value":
				outcome = acidcat.ValueOutcome(nil)
			case "failure":
				outcome = acidcat.FailureOutcome(map[string]any{"_tag": "Busy"})
			case "call-failure":
				cf := acidcat.NewCallFailure(acidcat.KindInternal, "The call failed.")
				outcome = acidcat.CallFailureOutcome(cf)
			default:
				t.Fatalf("case %d: unknown end %v", i, c["end"])
			}
			defs := defsMap(c)
			outSchema, _ := c["output"].(map[string]any)
			kind := OutputKindOf(outSchema, defs)
			var wantKind OutputKind
			switch c["kind"] {
			case "none":
				wantKind = OutputKind{Kind: OutputKindNone}
			case "document":
				wantKind = OutputKind{Kind: OutputKindDocument, MediaType: c["mediaType"].(string)}
			case "other":
				wantKind = OutputKind{Kind: OutputKindOther}
			default:
				t.Fatalf("case %d: unknown kind %v", i, c["kind"])
			}
			if kind != wantKind {
				t.Fatalf("case %d (%v): kind got %#v, want %#v", i, c, kind, wantKind)
			}
			gotWritten := WrittenOf(outcome, kind)
			wantWritten := Written(c["written"].(string))
			if gotWritten != wantWritten {
				t.Fatalf("case %d (%v): written got %q, want %q", i, c, gotWritten, wantWritten)
			}
		}
	})

	t.Run("inputs", func(t *testing.T) {
		for i, raw := range cases["inputs"].([]any) {
			c := raw.(map[string]any)
			defs := defsMap(c)
			prop, _ := c["property"].(map[string]any)
			got := StandardInputOf(prop, defs)
			want := StandardInputKind(c["reads"].(string))
			if got != want {
				t.Fatalf("case %d (%v): got %q, want %q", i, c, got, want)
			}
		}
	})

	parsePages := func(t *testing.T, v map[string]any) Pages {
		t.Helper()
		switch v["limit"] {
		case "none":
			return Pages{Kind: PagesNoLimit}
		case "any":
			return Pages{Kind: PagesAnyLimit}
		case "up-to":
			return Pages{Kind: PagesLimitUpTo, Maximum: int64(v["maximum"].(float64))}
		default:
			t.Fatalf("unknown pages %v", v)
			return Pages{}
		}
	}

	t.Run("pagings", func(t *testing.T) {
		for i, raw := range cases["pagings"].([]any) {
			c := raw.(map[string]any)
			defs := defsMap(c)
			inSchema, _ := c["input"].(map[string]any)
			outSchema, _ := c["output"].(map[string]any)
			got := PagesOf(inSchema, outSchema, defs)
			if c["pages"] == nil {
				if got != nil {
					t.Fatalf("case %d (%v): got %#v, want nil", i, c, got)
				}
				continue
			}
			want := parsePages(t, c["pages"].(map[string]any))
			if got == nil || *got != want {
				t.Fatalf("case %d (%v): got %#v, want %#v", i, c, got, want)
			}
		}
	})

	t.Run("firstPages", func(t *testing.T) {
		for i, raw := range cases["firstPages"].([]any) {
			c := raw.(map[string]any)
			p := parsePages(t, c["pages"].(map[string]any))
			got := FirstPage(p, c["input"])
			if !acidcat.JSONEqual(got, c["sent"]) {
				t.Fatalf("case %d (%v):\n got: %#v\nwant: %#v", i, c, got, c["sent"])
			}
		}
	})

	t.Run("pageSteps", func(t *testing.T) {
		for i, raw := range cases["pageSteps"].([]any) {
			c := raw.(map[string]any)
			p := parsePages(t, c["pages"].(map[string]any))
			items := c["items"].([]any)
			step := AfterPage(p, c["input"], items, c["page"])
			if last, hasLast := c["last"]; hasLast {
				if !step.Done || !acidcat.JSONEqual(step.Last, last) {
					t.Fatalf("case %d (%v): got %#v, want last %#v", i, c, step, last)
				}
				continue
			}
			if step.Done || !acidcat.JSONEqual(step.NextInput, c["next"]) || !acidcat.JSONEqual(step.Gathered, c["gathered"]) {
				t.Fatalf("case %d (%v): got %#v, want next=%#v gathered=%#v", i, c, step, c["next"], c["gathered"])
			}
		}
	})
}

func TestCLIAliasModelCases(t *testing.T) {
	fixture := loadTestJSON(t, "spec-ts", "test", "fixtures", "cli-alias-cases.json")
	target := fixture["target"].(string)
	targetEntries := func(raw any) map[string]any {
		out := map[string]any{}
		for _, item := range raw.([]any) {
			entry := item.(map[string]any)
			if inTarget, _ := entry["inTarget"].(bool); !inTarget {
				continue
			}
			id := entry["id"].(string)
			def := map[string]any{"description": ""}
			if inObj, ok := entry["input"].(map[string]any); ok {
				def["input"] = inObj
			}
			out[id] = def
		}
		return out
	}
	capabilities := targetEntries(fixture["capabilities"])
	events := targetEntries(fixture["events"])

	t.Run("aliases", func(t *testing.T) {
		cases := fixture["cases"].([]any)
		if len(cases) == 0 {
			t.Fatal("empty alias cases")
		}
		for i, raw := range cases {
			c := raw.(map[string]any)
			var surfaces []any
			if hasSurf, _ := c["surface"].(bool); hasSurf {
				surfaces = []any{"cli"}
			} else {
				surfaces = []any{}
			}
			options := map[string]any{}
			if settings, exists := c["settings"]; exists {
				options["cli"] = settings
			}
			catalog := map[string]any{
				"targets": map[string]any{
					target: map[string]any{
						"surfaces": surfaces,
						"options":  options,
					},
				},
				"capabilities": capabilities,
				"events":       events,
			}
			res := checkAliases(catalog, target)
			aliasesJSON := make([]any, len(res.aliases))
			for j, a := range res.aliases {
				item := map[string]any{
					"name": a.name,
					"kind": string(a.kind),
					"id":   a.id,
				}
				if a.fixedInput != nil {
					item["input"] = a.fixedInput
				}
				if len(a.arguments) > 0 {
					item["arguments"] = a.arguments
				}
				aliasesJSON[j] = item
			}
			var defVal any
			if res.defaultAlias != nil {
				defVal = res.defaultAlias.name
			}
			actual := map[string]any{
				"errors":  res.errors,
				"aliases": aliasesJSON,
				"default": defVal,
			}
			expectedErrors := make([]any, 0)
			if rawErrs, ok := c["errors"].([]any); ok {
				for _, rawErr := range rawErrs {
					s, _ := rawErr.(string)
					// Go maps have no key order, so checkAliases lists unknown/extra keys in sorted order.
					s = strings.ReplaceAll(s, "other, nope", "nope, other")
					expectedErrors = append(expectedErrors, s)
				}
			}
			expected := map[string]any{
				"errors":  expectedErrors,
				"aliases": c["aliases"],
				"default": c["default"],
			}
			if !acidcat.JSONEqual(actual, expected) {
				t.Fatalf("case %d (%v):\n got: %s\nwant: %s", i, c, marshalJSON(actual, true), marshalJSON(expected, true))
			}
		}
	})

	t.Run("generic commands", func(t *testing.T) {
		generic := fixture["generic"].(map[string]any)
		capabilities := targetEntries(generic["capabilities"])
		events := targetEntries(generic["events"])
		cases := generic["cases"].([]any)
		if len(cases) == 0 {
			t.Fatal("empty generic command cases")
		}
		nameOrNull := func(name string) any {
			if name == "" {
				return nil
			}
			return name
		}
		for i, raw := range cases {
			c := raw.(map[string]any)
			res := checkAliases(map[string]any{
				"targets":      map[string]any{target: map[string]any{"surfaces": []any{"cli"}, "options": map[string]any{"cli": c["settings"]}}},
				"capabilities": capabilities,
				"events":       events,
			}, target)
			if !acidcat.JSONEqual(res.errors, c["errors"]) {
				t.Fatalf("case %d (%v):\n got: %v\nwant: %v", i, c, res.errors, c["errors"])
			}
			if len(res.errors) > 0 {
				continue
			}
			actual := map[string]any{
				callCapability: nameOrNull(res.generic.call),
				listCatalog:    nameOrNull(res.generic.list),
				watchEvent:     nameOrNull(res.generic.watch),
			}
			if !acidcat.JSONEqual(actual, c["commands"]) || res.generic.help != c["help"] {
				t.Fatalf("case %d (%v): got %v, help %v", i, c, actual, res.generic.help)
			}
		}
	})

	t.Run("readings", func(t *testing.T) {
		readings := fixture["readings"].(map[string]any)
		valueFlags := asStrings(t, readings["valueFlags"])
		cases := readings["cases"].([]any)
		if len(cases) == 0 {
			t.Fatal("empty readings cases")
		}
		for i, raw := range cases {
			c := raw.(map[string]any)
			rawPos := c["positions"].([]any)
			positions := make([]position, len(rawPos))
			for j, rp := range rawPos {
				pm := rp.(map[string]any)
				rep, _ := pm["repeated"].(bool)
				positions[j] = position{name: pm["name"].(string), repeated: rep}
			}
			got := readArguments(asStrings(t, c["args"]), positions, valueFlags)
			if rawRead, ok := c["read"]; ok {
				want := asStrings(t, rawRead)
				if got.missingValue != "" || !reflect.DeepEqual(got.args, want) {
					t.Fatalf("case %d (%v): got %#v, want read %#v", i, c, got, want)
				}
			} else {
				wantFlag := c["missingValue"].(string)
				if got.missingValue != wantFlag {
					t.Fatalf("case %d (%v): got %#v, want missingValue %q", i, c, got, wantFlag)
				}
			}
		}
	})
}

func TestCLIFilterModelCases(t *testing.T) {
	fixture := loadTestJSON(t, "spec-ts", "test", "fixtures", "cli-filter-cases.json")
	rawFields := fixture["fields"].([]any)
	fields := make([]FilterField, len(rawFields))
	for i, rf := range rawFields {
		fm := rf.(map[string]any)
		fields[i] = NewFilterField(fm["field"].(string), fm["schema"].(map[string]any), nil)
	}
	cases := fixture["cases"].([]any)
	if len(cases) == 0 {
		t.Fatal("empty filter cases")
	}
	for i, raw := range cases {
		c := raw.(map[string]any)
		texts := asStrings(t, c["texts"])
		parsed, uErr := ParseFilters(fields, texts)
		var actual map[string]any
		if uErr != nil {
			actual = map[string]any{"error": uErr.message}
		} else {
			actual = map[string]any{"filters": parsed}
		}
		expected := acidcat.DeepCopyMap(c)
		delete(expected, "texts")
		if !acidcat.JSONEqual(actual, expected) {
			t.Fatalf("case %d (%v):\n got: %s\nwant: %s", i, c, marshalJSON(actual, true), marshalJSON(expected, true))
		}
	}
}

func TestCLINullableScalarFilters(t *testing.T) {
	filterOf := func(field string, items map[string]any) map[string]any {
		return map[string]any{
			"type":     "object",
			"required": []any{"field", "op", "values"},
			"properties": map[string]any{
				"field":  map[string]any{"const": field},
				"op":     map[string]any{"enum": []any{"=", "!="}},
				"values": map[string]any{"type": "array", "minItems": float64(1), "items": items},
			},
		}
	}
	input := map[string]any{
		"type": "object",
		"$defs": map[string]any{
			"Size":          map[string]any{"type": "string", "enum": []any{"small", "large"}},
			"NullableCount": map[string]any{"type": []any{"null", "integer"}, "maximum": float64(10)},
		},
		"properties": map[string]any{
			"where": map[string]any{
				"type": "array",
				"items": map[string]any{
					"anyOf": []any{
						filterOf("active", map[string]any{"type": []any{"boolean", "null"}}),
						filterOf("backupSize", map[string]any{"anyOf": []any{map[string]any{"$ref": "#/$defs/Size"}, map[string]any{"type": "null"}}}),
						filterOf("code", map[string]any{"type": []any{"string", "null"}, "maxLength": float64(4)}),
						filterOf("count", map[string]any{"$ref": "#/$defs/NullableCount"}),
						filterOf("finish", map[string]any{"enum": []any{"matte", "gloss", nil}}),
						filterOf("label", map[string]any{"anyOf": []any{map[string]any{"type": "string"}, map[string]any{"type": "null"}}}),
						filterOf("meta", map[string]any{"anyOf": []any{map[string]any{"type": "object"}, map[string]any{"type": "null"}}}),
						filterOf("mixed", map[string]any{"type": []any{"string", "integer"}}),
						filterOf("nothing", map[string]any{"type": "null"}),
						filterOf("rank", map[string]any{"oneOf": []any{map[string]any{"type": "integer", "minimum": float64(1)}, map[string]any{"type": "null"}}}),
					},
				},
			},
		},
	}
	fields, ok := InputFilterFields(input)
	if !ok {
		t.Fatal("expected filter fields")
	}
	list, ok := FilterList(input)
	if !ok {
		t.Fatal("expected filter list")
	}
	wantList := "Filters (--where <field>=<value>,... or <field>!=<value>,...):\n  active=<true|false>\n  backupSize=<small|large>\n  code=<string>\n  count=<integer>\n  finish=<matte|gloss>\n  label=<string>\n  rank=<integer>"
	if list != wantList {
		t.Fatalf("filter list:\n got: %q\nwant: %q", list, wantList)
	}
	parsed, uErr := ParseFilters(fields, []string{
		"active=true",
		"backupSize=small",
		"code=null",
		"count=5",
		"finish!=gloss",
		"label=hi",
		"rank=2,3",
	})
	if uErr != nil {
		t.Fatalf("unexpected error: %s", uErr.message)
	}
	want := []any{
		map[string]any{"field": "active", "op": "=", "values": []any{true}},
		map[string]any{"field": "backupSize", "op": "=", "values": []any{"small"}},
		map[string]any{"field": "code", "op": "=", "values": []any{"null"}},
		map[string]any{"field": "count", "op": "=", "values": []any{float64(5)}},
		map[string]any{"field": "finish", "op": "!=", "values": []any{"gloss"}},
		map[string]any{"field": "label", "op": "=", "values": []any{"hi"}},
		map[string]any{"field": "rank", "op": "=", "values": []any{float64(2), float64(3)}},
	}
	if !acidcat.JSONEqual(parsed, want) {
		t.Fatalf("parsed:\n got: %s\nwant: %s", marshalJSON(parsed, true), marshalJSON(want, true))
	}
	for _, invalid := range []string{"active=null", "backupSize=medium", "code=12345", "count=11", "count=null", "finish=satin", "rank=0"} {
		if _, err := ParseFilters(fields, []string{invalid}); err == nil {
			t.Fatalf("%s must be refused", invalid)
		}
	}
}

func TestGenericLayout(t *testing.T) {
	if Layout(nil) != "" {
		t.Fatalf("expected empty string for nil")
	}
	if Layout(map[string]any{}) != "(empty)" {
		t.Fatalf("expected (empty)")
	}
	if Layout([]any{}) != "(none)" {
		t.Fatalf("expected (none)")
	}
	ui := NewCLIUI(false)
	gotTable := ui.Table([]string{"h"}, [][]string{{"😀😀", "x"}, {"ab", "y"}})
	if gotTable != "h\n😀😀\nab" {
		t.Fatalf("unexpected table:\n%s", gotTable)
	}
	colored := NewCLIUI(true)
	if colored.Error("x") != "\x1b[31mx\x1b[39m" {
		t.Fatalf("unexpected color: %q", colored.Error("x"))
	}
}

func TestOutputViews(t *testing.T) {
	data, err := os.ReadFile("../../../test-support/output-views.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Request, Selected string
		First, Second     bool
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	views := map[string]any{
		"first":  map[string]any{"select": "/a~1b~0c", "contentMediaType": "text/plain"},
		"second": map[string]any{"select": "/second", "contentMediaType": "text/plain"},
	}
	for _, c := range cases {
		report := map[string]any{}
		if c.First {
			report["a/b~c"] = ""
		}
		if c.Second {
			report["second"] = "two"
		}
		var args []string
		switch c.Request {
		case "auto":
		case "json":
			args = []string{"--json"}
		default:
			args = []string{"--view", c.Request}
		}
		p := printer{}
		_, failure := p.viewArgs(map[string]any{"views": views}, args, nil)
		var value any
		var media string
		if failure == nil {
			value, media, failure = p.choice.project(views, []any{"first", "second"}, report)
		}
		if c.Selected == "error" {
			if failure == nil || failure.Kind != acidcat.KindInvalidInput {
				t.Errorf("%+v: expected invalid-input, got %v", c, failure)
			}
			continue
		}
		want := map[string]any{"first": "", "second": "two", "full": report}[c.Selected]
		wantMedia := "text/plain"
		if c.Selected == "full" {
			wantMedia = "application/json"
		}
		if failure != nil || media != wantMedia || !reflect.DeepEqual(value, want) {
			t.Errorf("%+v: got %v (%s), failure %v", c, value, media, failure)
		}
	}
}

func TestCLIFlagSetsModelCases(t *testing.T) {
	fixture := loadTestJSON(t, "spec-ts", "test", "fixtures", "cli-flagsets-cases.json")

	t.Run("validation", func(t *testing.T) {
		for i, raw := range fixture["validationCases"].([]any) {
			row := raw.(map[string]any)
			in := row["input"].(map[string]any)
			childProps := map[string]any{"address": map[string]any{"type": "string"}}
			if in["primaryIsBool"].(bool) {
				childProps["address"] = map[string]any{"type": "boolean"}
			}
			if in["hasForbiddenChild"].(bool) {
				childProps["upload"] = map[string]any{"type": "string", "format": "acidcat-attachment"}
			}
			propSchema := map[string]any{"type": "string"}
			if in["isObjectWithProps"].(bool) {
				propSchema = map[string]any{"type": "object", "properties": childProps}
				if in["primaryRequired"].(bool) {
					propSchema["required"] = []any{"address"}
				}
			}
			topProps := map[string]any{"capnp": propSchema}
			if in["hasCollision"].(bool) {
				topProps["capnpAddress"] = map[string]any{"type": "string"}
			}
			flagSetDef := map[string]any{}
			if in["hasPrimary"].(bool) {
				flagSetDef["primary"] = "missing"
				if in["primaryInProps"].(bool) {
					flagSetDef["primary"] = "address"
				}
			}
			cliOpts := map[string]any{"flagCase": "kebab", "flagSets": map[string]any{"impl.run": map[string]any{"capnp": flagSetDef}}}
			if in["inAliasArguments"].(bool) {
				cliOpts["aliases"] = map[string]any{"run": map[string]any{"capability": "impl.run", "arguments": []any{"capnp"}}}
			}
			audience := []any{"other"}
			if in["inTarget"].(bool) {
				audience = []any{"cli", "other"}
			}
			capEntry := map[string]any{
				"description": "Run.",
				"audience":    audience,
				"input":       map[string]any{"type": "object", "properties": topProps},
			}
			if !in["propVisible"].(bool) {
				capEntry["inputPropertyAudience"] = map[string]any{"capnp": []any{"other"}}
			}
			catalog := map[string]any{
				"acidcat": "0.1",
				"targets": map[string]any{
					"cli":   map[string]any{"surfaces": []any{"cli"}, "options": map[string]any{"cli": cliOpts}},
					"other": map[string]any{"surfaces": []any{"http"}},
				},
				"capabilities": map[string]any{"impl.run": capEntry},
			}
			allErrs := append(checkCLIFlags(catalog, "cli"), checkAliases(acidcat.TargetCatalog(catalog, "cli"), "cli").errors...)
			if (len(allErrs) == 0) != row["valid"].(bool) {
				t.Fatalf("case %d (%s): valid=%v want %v, errors=%v", i, row["reason"], len(allErrs) == 0, row["valid"], allErrs)
			}
		}
	})

	t.Run("runtime", func(t *testing.T) {
		for i, raw := range fixture["runtimeCases"].([]any) {
			row := raw.(map[string]any)
			in, want := row["input"].(map[string]any), row["result"].(map[string]any)
			webhook := map[string]any{
				"type": "object", "title": "Webhook",
				"properties": map[string]any{"cert": map[string]any{"type": "string"}, "timeoutMs": map[string]any{"type": "integer"}},
			}
			if in["hasRequiredChild"].(bool) {
				webhook["required"] = []any{"cert"}
			}
			inputSchema := map[string]any{
				"type": "object",
				"properties": map[string]any{
					"note":    map[string]any{"type": "string", "contentMediaType": "text/plain"},
					"webhook": webhook,
				},
			}
			if in["topRequired"].(bool) {
				inputSchema["required"] = []any{"webhook"}
			}
			var args []string
			if in["stdinRequested"].(bool) {
				args = append(args, "--note", "-")
			}
			if in["hasRequiredChild"].(bool) && in["requiredChildGiven"].(bool) {
				args = append(args, "--webhook-cert", "cert.pem")
			}
			if in["optionalChildGiven"].(bool) {
				args = append(args, "--webhook-timeout-ms", "0")
			}
			stdinReads := 0
			ioCfg := &CLIIO{
				Stdout: func(string) {}, Stderr: func(string) {}, Write: func(string) {},
				Stdin: func() ([]byte, error) { stdinReads++; return []byte("from-stdin"), nil },
			}
			parsed, uErr := parseFlags(args, acidcat.CLIInputSchema(inputSchema, map[string]map[string]any{}), cliFlagConfig{flagCase: flagCaseKebab, flagSets: cliFlagSets{"webhook": {}}}, ioCfg, "impl.run", nil)
			if (stdinReads > 0) != want["readsStdin"].(bool) {
				t.Fatalf("case %d: stdinReads=%d want %v", i, stdinReads, want["readsStdin"])
			}
			if want["outcome"].(string) == "missing-required" {
				if uErr == nil || uErr.code != int(want["exitCode"].(float64)) || !strings.Contains(uErr.message, "--webhook-cert") {
					t.Fatalf("case %d: uErr=%v want --webhook-cert exit %v", i, uErr, want["exitCode"])
				}
				continue
			}
			if uErr != nil {
				t.Fatalf("case %d: unexpected uErr=%v", i, uErr)
			}
			if _, has := parsed["webhook"]; has != want["includeProperty"].(bool) {
				t.Fatalf("case %d: include=%v want=%v", i, has, want["includeProperty"])
			}
			if want["outcome"].(string) == "empty-object" && !acidcat.JSONEqual(parsed["webhook"], map[string]any{}) {
				t.Fatalf("case %d: got %v, want {}", i, parsed["webhook"])
			}
		}
	})
}
