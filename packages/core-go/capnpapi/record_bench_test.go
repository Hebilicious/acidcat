package capnpapi_test

import (
	"context"
	"fmt"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
)

type benchDeviceClass string
type benchDeviceState string
type benchStepStatus string

type benchDeviceSummary struct {
	ID    string           `json:"id"`
	Name  string           `json:"name"`
	Class benchDeviceClass `json:"class"`
	State benchDeviceState `json:"state"`
	Ready bool             `json:"ready"`
}

type benchDeviceListOutput struct {
	Devices []benchDeviceSummary `json:"devices"`
}

type benchPulseInput struct {
	DeviceID string `json:"deviceId"`
	Duration int64  `json:"duration"`
}

type benchPulseOutput struct {
	Accepted bool `json:"accepted"`
}

type benchStep struct {
	UID         string                   `json:"uid"`
	ParentUID   string                   `json:"parentUid"`
	Name        string                   `json:"name"`
	Status      benchStepStatus          `json:"status"`
	Attempt     int64                    `json:"attempt"`
	CreatedAt   int64                    `json:"createdAt"`
	UpdatedAt   int64                    `json:"updatedAt"`
	StartedAt   acidcat.Nullable[int64]  `json:"startedAt,omitempty"`
	CompletedAt acidcat.Nullable[int64]  `json:"completedAt,omitempty"`
	Error       acidcat.Nullable[string] `json:"error,omitempty"`
}

type benchStepListOutput struct {
	Steps []benchStep `json:"steps"`
}

func startFastPathBenchServer(b *testing.B) (*capnpapi.Client, func()) {
	b.Helper()

	devices := make([]benchDeviceSummary, 64)
	for i := range devices {
		devices[i] = benchDeviceSummary{
			ID:    fmt.Sprintf("dev-%02d", i),
			Name:  fmt.Sprintf("Device %d", i),
			Class: "mount",
			State: "ready",
			Ready: true,
		}
	}
	steps := make([]benchStep, 64)
	for i := range steps {
		s := benchStep{
			UID:       fmt.Sprintf("step-%02d", i),
			ParentUID: "task-1",
			Name:      "slew",
			Status:    "completed",
			Attempt:   1,
			CreatedAt: 1700000000,
			UpdatedAt: 1700000010,
			StartedAt: acidcat.Some(int64(1700000001)),
		}
		if i%2 == 0 {
			s.CompletedAt = acidcat.Some(int64(1700000009))
			s.Error = acidcat.Null[string]()
		} else {
			s.CompletedAt = acidcat.Null[int64]()
			s.Error = acidcat.Some("transient-timeout")
		}
		steps[i] = s
	}

	app, err := acidcat.NewApp[struct{}]().
		Title("Bench").
		Description("Benchmark app.").
		Target("api", "capnp").
		Type("DeviceClass", map[string]any{
			"enum": []any{"mount", "camera", "dome", "focuser"},
		}).
		Type("DeviceState", map[string]any{
			"enum": []any{"unknown", "disconnected", "ready", "busy", "faulted"},
		}).
		Type("StepStatus", map[string]any{
			"enum": []any{"pending", "in-progress", "completed", "failed"},
		}).
		Type("DeviceSummary", map[string]any{
			"type":                 "object",
			"additionalProperties": false,
			"properties": map[string]any{
				"id":    map[string]any{"type": "string", "minLength": 1},
				"name":  map[string]any{"type": "string"},
				"class": map[string]any{"$ref": "#/$defs/DeviceClass"},
				"state": map[string]any{"$ref": "#/$defs/DeviceState"},
				"ready": map[string]any{"type": "boolean"},
			},
			"required": []any{"id", "name", "class", "state", "ready"},
		}).
		Type("Step", map[string]any{
			"type":                 "object",
			"additionalProperties": false,
			"properties": map[string]any{
				"uid":         map[string]any{"type": "string", "minLength": 1},
				"parentUid":   map[string]any{"type": "string", "minLength": 1},
				"name":        map[string]any{"type": "string", "minLength": 1},
				"status":      map[string]any{"$ref": "#/$defs/StepStatus"},
				"attempt":     map[string]any{"type": "integer", "minimum": 0},
				"createdAt":   map[string]any{"type": "integer"},
				"updatedAt":   map[string]any{"type": "integer"},
				"startedAt":   map[string]any{"type": []any{"integer", "null"}},
				"completedAt": map[string]any{"type": []any{"integer", "null"}},
				"error":       map[string]any{"type": []any{"string", "null"}},
			},
			"required": []any{"uid", "parentUid", "name", "status", "attempt", "createdAt", "updatedAt"},
		}).
		Capability(
			acidcat.NewCapability[struct{}, acidcat.NoInput, benchDeviceListOutput, acidcat.NoFailure]("device.list", "List devices.").
				Audience("api").
				OutputSchema(map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"devices": map[string]any{
							"type":     "array",
							"maxItems": 256,
							"items":    map[string]any{"$ref": "#/$defs/DeviceSummary"},
						},
					},
					"required": []any{"devices"},
				}).
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (benchDeviceListOutput, error) {
					return benchDeviceListOutput{Devices: devices}, nil
				}),
		).
		Capability(
			acidcat.NewCapability[struct{}, benchPulseInput, benchPulseOutput, acidcat.NoFailure]("mount.pulse", "Pulse mount.").
				Audience("api").
				InputSchema(map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"deviceId": map[string]any{"type": "string", "minLength": 1, "x-mcp-header": "Device-Id"},
						"duration": map[string]any{"type": "integer", "minimum": -9223372036854, "maximum": 9223372036854, "description": "Milliseconds."},
					},
					"required": []any{"deviceId", "duration"},
				}).
				OutputSchema(map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"accepted": map[string]any{"type": "boolean"},
					},
					"required": []any{"accepted"},
				}).
				Run(func(_ context.Context, _ benchPulseInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (benchPulseOutput, error) {
					return benchPulseOutput{Accepted: true}, nil
				}),
		).
		Capability(
			acidcat.NewCapability[struct{}, acidcat.NoInput, benchStepListOutput, acidcat.NoFailure]("step.list", "List steps.").
				Audience("api").
				OutputSchema(map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"steps": map[string]any{
							"type":  "array",
							"items": map[string]any{"$ref": "#/$defs/Step"},
						},
					},
					"required": []any{"steps"},
				}).
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (benchStepListOutput, error) {
					return benchStepListOutput{Steps: steps}, nil
				}),
		).
		Build()
	if err != nil {
		b.Fatal(err)
	}

	bindingsJSON := `{
		"handle": "0x8000000000000001",
		"services": {
			"api": {
				"id": "0x8000000000000002",
				"methods": [
					{"id": "device.list", "kind": "invoke", "name": "deviceList", "ordinal": 0, "result": "DeviceListOutcome"},
					{"id": "mount.pulse", "kind": "invoke", "name": "mountPulse", "ordinal": 1, "input": "PulseInput", "result": "PulseOutcome"},
					{"id": "step.list", "kind": "invoke", "name": "stepList", "ordinal": 2, "result": "StepListOutcome"}
				]
			}
		},
		"enums": {
			"DeviceClass": ["mount", "camera", "dome", "focuser"],
			"DeviceState": ["unknown", "disconnected", "ready", "busy", "faulted"],
			"StepStatus": ["pending", "in-progress", "completed", "failed"]
		},
		"types": {
			"DeviceSummary": {
				"words": 1, "pointers": 2,
				"fields": [
					{"name": "id", "key": "id", "type": "Text", "offset": 0},
					{"name": "name", "key": "name", "type": "Text", "offset": 1},
					{"name": "class", "key": "class", "type": "DeviceClass", "offset": 0},
					{"name": "state", "key": "state", "type": "DeviceState", "offset": 1},
					{"name": "ready", "key": "ready", "type": "Bool", "offset": 32}
				]
			},
			"DeviceListOutput": {
				"words": 0, "pointers": 1,
				"fields": [{"name": "devices", "key": "devices", "type": "List(DeviceSummary)", "offset": 0}]
			},
			"DeviceListOutcome": {
				"words": 1, "pointers": 1, "tag": 0,
				"fields": [
					{"name": "value", "key": "value", "type": "DeviceListOutput", "offset": 0, "arm": 0},
					{"name": "callFailure", "key": "callFailure", "type": "AcidCatCallFailure", "offset": 0, "arm": 1}
				]
			},
			"PulseInput": {
				"words": 1, "pointers": 1,
				"fields": [
					{"name": "deviceId", "key": "deviceId", "type": "Text", "offset": 0},
					{"name": "duration", "key": "duration", "type": "Int64", "offset": 0}
				]
			},
			"PulseOutput": {
				"words": 1, "pointers": 0,
				"fields": [{"name": "accepted", "key": "accepted", "type": "Bool", "offset": 0}]
			},
			"PulseOutcome": {
				"words": 1, "pointers": 1, "tag": 0,
				"fields": [
					{"name": "value", "key": "value", "type": "PulseOutput", "offset": 0, "arm": 0},
					{"name": "callFailure", "key": "callFailure", "type": "AcidCatCallFailure", "offset": 0, "arm": 1}
				]
			},
			"Step": {
				"words": 6, "pointers": 4,
				"fields": [
					{"name": "uid", "key": "uid", "type": "Text", "offset": 0},
					{"name": "parentUid", "key": "parentUid", "type": "Text", "offset": 1},
					{"name": "name", "key": "name", "type": "Text", "offset": 2},
					{"name": "error", "key": "error", "type": "Text", "offset": 3, "optional": true, "nullable": true},
					{"name": "status", "key": "status", "type": "StepStatus", "offset": 0},
					{"name": "attempt", "key": "attempt", "type": "Int64", "offset": 1},
					{"name": "createdAt", "key": "createdAt", "type": "Int64", "offset": 2},
					{"name": "updatedAt", "key": "updatedAt", "type": "Int64", "offset": 3},
					{"name": "startedAt", "key": "startedAt", "type": "Int64", "offset": 4, "optional": true, "nullable": true, "presence": 16},
					{"name": "completedAt", "key": "completedAt", "type": "Int64", "offset": 5, "optional": true, "nullable": true, "presence": 17}
				]
			},
			"StepListOutput": {
				"words": 0, "pointers": 1,
				"fields": [{"name": "steps", "key": "steps", "type": "List(Step)", "offset": 0}]
			},
			"StepListOutcome": {
				"words": 1, "pointers": 1, "tag": 0,
				"fields": [
					{"name": "value", "key": "value", "type": "StepListOutput", "offset": 0, "arm": 0},
					{"name": "callFailure", "key": "callFailure", "type": "AcidCatCallFailure", "offset": 0, "arm": 1}
				]
			}
		}
	}`
	bindings, err := capnpapi.ParseBindings([]byte(bindingsJSON), "api")
	if err != nil {
		b.Fatal(err)
	}
	srv := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{
		Target:   "api",
		Mode:     capnpapi.ModeDirect,
		Context:  struct{}{},
		Bindings: bindings,
	})
	served, err := capnpapi.Serve(srv, capnpapi.ServeOptions{Address: "127.0.0.1:0"})
	if err != nil {
		b.Fatal(err)
	}
	client, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{
		Address:  served.Address,
		Mode:     capnpapi.ModeDirect,
		Bindings: bindings,
	})
	if err != nil {
		served.Close(context.Background())
		b.Fatal(err)
	}
	return client, func() {
		client.Close(context.Background())
		served.Close(context.Background())
	}
}

func BenchmarkFastPathDeviceList64(b *testing.B) {
	client, cleanup := startFastPathBenchServer(b)
	defer cleanup()
	var out benchDeviceListOutput
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		res := client.InvokeInto(context.Background(), "device.list", nil, &out)
		if res.Kind != acidcat.OutcomeValue || len(out.Devices) != 64 {
			b.Fatalf("unexpected outcome: %+v", res)
		}
	}
}

func BenchmarkFastPathPulseInput(b *testing.B) {
	client, cleanup := startFastPathBenchServer(b)
	defer cleanup()
	in := benchPulseInput{DeviceID: "mount-1", Duration: 500}
	var out benchPulseOutput
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		res := client.InvokeInto(context.Background(), "mount.pulse", in, &out)
		if res.Kind != acidcat.OutcomeValue || !out.Accepted {
			b.Fatalf("unexpected outcome: %+v", res)
		}
	}
}

func BenchmarkFastPathStepList64Nullable(b *testing.B) {
	client, cleanup := startFastPathBenchServer(b)
	defer cleanup()
	var out benchStepListOutput
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		res := client.InvokeInto(context.Background(), "step.list", nil, &out)
		if res.Kind != acidcat.OutcomeValue || len(out.Steps) != 64 {
			b.Fatalf("unexpected outcome: %+v", res)
		}
	}
}
