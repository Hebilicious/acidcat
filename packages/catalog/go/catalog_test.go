package catalog_test

import (
	"encoding/json"
	"maps"
	"math"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/Hebilicious/acidcat/packages/catalog/go"
	"github.com/Hebilicious/acidcat/packages/catalog/go/examples/garage"
)

func TestWritesTheGarageCatalogInCanonicalForm(t *testing.T) {
	rendered, err := garage.Catalog().Render()
	if err != nil {
		t.Fatal(err)
	}
	expectBytes(t, rendered, "examples/garage/acidcatgen/garage.acidcat.json")
}

func TestWritesEveryValueOfTheSharedTestCatalog(t *testing.T) {
	input, err := os.ReadFile("../testdata/canonical.json")
	if err != nil {
		t.Fatal(err)
	}
	var document map[string]any
	if err := json.Unmarshal(input, &document); err != nil {
		t.Fatal(err)
	}
	text, err := catalog.CanonicalText(document)
	if err != nil {
		t.Fatal(err)
	}
	expectBytes(t, text, "../testdata/acidcatgen/canonical.acidcat.json")
}

// JSON gives Go only float64 numbers, so the integer types are written here.
func TestWritesGoIntegersAbove2To53AsFloats(t *testing.T) {
	text, err := catalog.CanonicalText(map[string]any{"x-integers": []any{
		int(9007199254740992), int(9007199254740993), int64(-9007199254740993), int64(math.MaxInt64),
	}})
	if err != nil {
		t.Fatal(err)
	}
	want := "{\n  \"x-integers\": [\n    9007199254740992,\n    9007199254740992,\n    -9007199254740992,\n    9223372036854776000\n  ]\n}\n"
	if text != want {
		t.Fatalf("got\n%s", text)
	}
}

type invalidCase struct {
	Name          string           `json:"name"`
	BooleanSchema bool             `json:"booleanSchema"`
	Document      *invalidDocument `json:"document"`
	Ops           []invalidCaseOp  `json:"ops"`
	LibraryErrors []string         `json:"libraryErrors"`
}

type invalidDocument struct {
	Targets      map[string]invalidTarget     `json:"targets"`
	Defs         map[string]catalog.Schema    `json:"$defs"`
	Capabilities map[string]invalidCapability `json:"capabilities"`
	Events       map[string]invalidEvent      `json:"events"`
}

type invalidTarget struct {
	Surfaces []string       `json:"surfaces"`
	Options  catalog.Schema `json:"options"`
}

type invalidCapability struct {
	InputPropertyAudience map[string][]string           `json:"inputPropertyAudience"`
	Description           string                        `json:"description"`
	Audience              []string                      `json:"audience"`
	Input                 catalog.Schema                `json:"input"`
	Output                catalog.Schema                `json:"output"`
	State                 catalog.Schema                `json:"state"`
	Failures              map[string]catalog.Schema     `json:"failures"`
	Views                 map[string]catalog.OutputView `json:"views"`
}

type invalidEvent struct {
	Description string         `json:"description"`
	Audience    []string       `json:"audience"`
	Input       catalog.Schema `json:"input"`
	Payload     catalog.Schema `json:"payload"`
}

type invalidCaseOp struct {
	Kind        string         `json:"kind"`
	Name        string         `json:"name"`
	Surfaces    []string       `json:"surfaces"`
	Schema      catalog.Schema `json:"schema"`
	Description string         `json:"description"`
	Audience    []string       `json:"audience"`
}

func TestReportsTheSharedInvalidCatalogCases(t *testing.T) {
	raw, err := os.ReadFile("../testdata/invalid.json")
	if err != nil {
		t.Fatal(err)
	}
	var envelope struct {
		Cases []json.RawMessage `json:"cases"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		t.Fatal(err)
	}
	for _, entry := range envelope.Cases {
		var meta struct {
			Name          string   `json:"name"`
			BooleanSchema bool     `json:"booleanSchema"`
			LibraryErrors []string `json:"libraryErrors"`
		}
		if err := json.Unmarshal(entry, &meta); err != nil {
			t.Fatal(err)
		}
		if len(meta.LibraryErrors) == 0 || meta.BooleanSchema {
			continue
		}
		var tc invalidCase
		if err := json.Unmarshal(entry, &tc); err != nil {
			t.Fatalf("%s: %v", meta.Name, err)
		}
		t.Run(tc.Name, func(t *testing.T) {
			c := catalog.New("", "")
			if len(tc.Ops) > 0 {
				for _, op := range tc.Ops {
					switch op.Kind {
					case "target":
						c.Target(op.Name, catalog.Target{Surfaces: op.Surfaces})
					case "type":
						c.Type(op.Name, op.Schema)
					case "capability":
						c.Capability(op.Name, catalog.Capability{Description: op.Description, Audience: op.Audience})
					case "event":
						c.Event(op.Name, catalog.Event{Description: op.Description, Audience: op.Audience})
					default:
						t.Fatalf("unsupported op kind %q", op.Kind)
					}
				}
			} else if tc.Document != nil {
				for _, name := range slices.Sorted(maps.Keys(tc.Document.Targets)) {
					c.Target(name, catalog.Target{Surfaces: tc.Document.Targets[name].Surfaces, Options: tc.Document.Targets[name].Options})
				}
				for _, name := range slices.Sorted(maps.Keys(tc.Document.Defs)) {
					c.Type(name, tc.Document.Defs[name])
				}
				for _, id := range slices.Sorted(maps.Keys(tc.Document.Capabilities)) {
					cap := tc.Document.Capabilities[id]
					c.Capability(id, catalog.Capability{
						Description:           cap.Description,
						Audience:              cap.Audience,
						InputPropertyAudience: cap.InputPropertyAudience,
						Input:                 cap.Input,
						Output:                cap.Output,
						State:                 cap.State,
						Failures:              cap.Failures,
						Views:                 cap.Views,
					})
				}
				for _, id := range slices.Sorted(maps.Keys(tc.Document.Events)) {
					ev := tc.Document.Events[id]
					c.Event(id, catalog.Event{
						Description: ev.Description,
						Audience:    ev.Audience,
						Input:       ev.Input,
						Payload:     ev.Payload,
					})
				}
			}
			want := make([]string, len(tc.LibraryErrors))
			for i, message := range tc.LibraryErrors {
				want[i] = strings.ReplaceAll(message, "{typeFn}", "Type")
			}
			if got := c.Validate(); !reflect.DeepEqual(got, want) {
				t.Fatalf("got %q, want %q", got, want)
			}
			if _, err := c.Render(); err == nil || !strings.Contains(err.Error(), "does not conform") {
				t.Fatalf("Render should refuse a catalog that breaks a rule, got %v", err)
			}
		})
	}
}

func TestReportsATypeThatIsNotAnObject(t *testing.T) {
	c := catalog.New("", "").Target("cli", catalog.Target{Surfaces: []string{"cli"}})
	c.Type("Nothing", nil)
	c.Capability("a.d", catalog.Capability{Description: "z", Output: catalog.Schema{"type": "object", "additionalProperties": false, "items": true}})
	want := []string{"the type Nothing is not a JSON object"}
	if got := c.Validate(); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestWritesTheHintsOfACapabilityInCanonicalOrder(t *testing.T) {
	rendered, err := catalog.New("", "").
		Target("agents", catalog.Target{Surfaces: []string{"mcp"}}).
		Capability("notes.count.read", catalog.Capability{
			State:       catalog.Schema{"type": "integer"},
			Idempotent:  new(true),
			Destructive: new(false),
			ReadOnly:    true,
			Audience:    []string{"agents"},
			Description: "Read the number of notes.",
		}).
		Render()
	if err != nil {
		t.Fatal(err)
	}
	expectBytes(t, rendered, "../testdata/acidcatgen/hints.acidcat.json")
}

func TestWritesTheFiltersOfAnItemSchema(t *testing.T) {
	c := catalog.New("", "").Target("agents", catalog.Target{Surfaces: []string{"mcp"}})
	size := c.Type("Size", catalog.Schema{"type": "string", "enum": []any{"small", "large"}})
	sizes := c.Type("Sizes", catalog.Schema{"type": "array", "items": size})
	nullableCount := c.Type("NullableCount", catalog.Schema{"type": []string{"null", "integer"}})
	part := c.Type("Part", catalog.Schema{
		"type": "object",
		"properties": catalog.Schema{
			"name":           catalog.Schema{"type": "string"},
			"size":           size,
			"sizes":          sizes,
			"finish":         catalog.Schema{"enum": []any{"matte", "gloss"}},
			"count":          catalog.Schema{"type": "integer"},
			"weight":         catalog.Schema{"type": "number"},
			"stocked":        catalog.Schema{"type": "boolean"},
			"code":           catalog.Schema{"type": []any{"string", "null"}},
			"label":          catalog.Schema{"anyOf": []any{catalog.Schema{"type": "string"}, catalog.Schema{"type": "null"}}},
			"rank":           catalog.Schema{"oneOf": []any{catalog.Schema{"type": "integer"}, catalog.Schema{"type": "null"}}},
			"backupSize":     catalog.Schema{"anyOf": []any{size, catalog.Schema{"type": "null"}}},
			"nullableFinish": catalog.Schema{"enum": []any{"matte", "gloss", nil}},
			"nullableCount":  nullableCount,
			"dimensions":     catalog.Schema{"type": "object"},
			"meta":           catalog.Schema{"anyOf": []any{catalog.Schema{"type": "object"}, catalog.Schema{"type": "null"}}},
			"mixed":          catalog.Schema{"type": []any{"string", "integer"}},
			"nothing":        catalog.Schema{"type": "null"},
			"tags":           catalog.Schema{"type": "array", "items": catalog.Schema{"type": "string"}},
			"notes":          catalog.Schema{"type": "array", "items": catalog.Schema{"type": "object"}},
			"matrix":         catalog.Schema{"type": "array", "items": catalog.Schema{"type": "array", "items": catalog.Schema{"type": "integer"}}},
		},
	})
	rendered, err := c.Capability("parts.list", catalog.Capability{
		Description: "List the parts that match the filters.",
		Audience:    []string{"agents"},
		ReadOnly:    true,
		Input:       catalog.Schema{"type": "object", "properties": catalog.Schema{"where": c.Where(part)}},
		Output:      catalog.Schema{"type": "array", "items": part},
	}).Render()
	if err != nil {
		t.Fatal(err)
	}
	expectBytes(t, rendered, "../testdata/acidcatgen/where.acidcat.json")
}

func TestRefusesFiltersForAnItemSchemaWithNoFilterableField(t *testing.T) {
	c := catalog.New("", "")
	c.Where(catalog.Schema{"type": "object", "properties": catalog.Schema{"tags": catalog.Schema{"type": "array"}}})
	if _, err := c.Render(); err == nil || !strings.Contains(err.Error(), "no filterable field") {
		t.Fatalf("Render should refuse filters with no filterable field, got %v", err)
	}
}

func TestWritesOptionsCliFlagSetsInCanonicalForm(t *testing.T) {
	rendered, err := catalog.New("", "").
		Target("cli", catalog.Target{
			Surfaces: []string{"cli"},
			Options: catalog.Schema{
				"cli": catalog.Schema{
					"flagSets": catalog.Schema{
						"implementation.conform": catalog.Schema{
							"webhook": catalog.Schema{},
							"capnp":   catalog.Schema{"primary": "address"},
						},
					},
				},
			},
		}).
		Capability("implementation.conform", catalog.Capability{
			Description: "Run conformance checks.",
			Audience:    []string{"cli"},
			Input: catalog.Schema{
				"type": "object",
				"properties": catalog.Schema{
					"capnp": catalog.Schema{
						"type":     "object",
						"title":    "Cap'n Proto",
						"required": []string{"address"},
						"properties": catalog.Schema{
							"address": catalog.Schema{"type": "string"},
							"tls":     catalog.Schema{"type": "boolean"},
						},
					},
					"webhook": catalog.Schema{
						"type":     "object",
						"title":    "Webhook",
						"required": []string{"cert"},
						"properties": catalog.Schema{
							"cert":     catalog.Schema{"type": "string"},
							"minTtlMs": catalog.Schema{"type": "integer"},
						},
					},
				},
			},
		}).
		Render()
	if err != nil {
		t.Fatal(err)
	}
	expectBytes(t, rendered, "../testdata/acidcatgen/flagsets.acidcat.json")
}

func expectBytes(t *testing.T, rendered, path string) {
	t.Helper()
	expected, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if rendered != string(expected) {
		t.Fatalf("the rendered catalog differs from %s:\n%s", path, rendered)
	}
}
