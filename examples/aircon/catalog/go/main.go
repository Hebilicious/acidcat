package main

import (
	"fmt"
	"os"

	"github.com/Hebilicious/acidcat/packages/catalog/go"
)

type schema = catalog.Schema

func airconCatalog() *catalog.Catalog {
	c := catalog.New(
		"Living-room air conditioner",
		"Control and monitor one split-unit air conditioner on the home network.",
	)

	c.Scopes("admin").
		Target("app", catalog.Target{
			Description: "The phone, desktop and web apps that people use.",
			Surfaces:    []string{"typescript", "rust", "go", "webmcp", "acme:swift", "acme:kotlin"},
		}).
		Target("taskbar", catalog.Target{
			Description: "A desktop taskbar widget showing the status and a power toggle.",
			Surfaces:    []string{"typescript"},
		}).
		Target("cli", catalog.Target{Surfaces: []string{"cli"}, Options: schema{
			"cli": schema{"aliases": schema{
				"status":        schema{"capability": "aircon.status.get"},
				"--on":          schema{"capability": "aircon.power.set", "input": schema{"on": true}},
				"--off":         schema{"capability": "aircon.power.set", "input": schema{"on": false}},
				"aircon power":  schema{"capability": "aircon.power.set"},
				"follow":        schema{"event": "aircon.status.changed"},
				"fan":           schema{"capability": "aircon.fan.set"},
				"fan auto":      schema{"capability": "aircon.fan.set", "input": schema{"speed": "auto"}},
				"fan high":      schema{"capability": "aircon.fan.set", "input": schema{"speed": "high"}},
				"serve":         schema{"capability": "aircon.server.run"},
				"mcp":           schema{"capability": "aircon.mcp.serve"},
				"export":        schema{"capability": "aircon.status.export", "arguments": []string{"path"}},
				"report":        schema{"capability": "aircon.status.report"},
				"export report": schema{"capability": "aircon.status.report"},
				"restore":       schema{"capability": "aircon.status.restore"},
				"readings":      schema{"capability": "aircon.readings.list"},
			}, "default": "status", "generic": schema{"help": false}, "flagSets": schema{
				"aircon.server.run": schema{"admin": schema{"primary": "token"}},
			}, "preferredViews": schema{"aircon.status.report": []string{"source"}}},
		}}).
		Target("mcp", catalog.Target{Description: "Agents, through an MCP server.", Surfaces: []string{"mcp"}, Options: schema{"mcp": schema{"skills": []string{"aircon"}}}}).
		Target("api", catalog.Target{Description: "Home-automation systems and scripts.", Surfaces: []string{"http", "capnp"}})

	mode := c.Type("Mode", schema{"enum": []any{"cool", "heat", "dry", "fan", "auto"}})
	fanSpeed := c.Type("FanSpeed", schema{"enum": []any{"auto", "low", "medium", "high"}})
	day := c.Type("Day", schema{"enum": []any{"mon", "tue", "wed", "thu", "fri", "sat", "sun"}})
	alert := c.Type("Alert", schema{"enum": []any{"filter", "frost"}})
	hour := schema{"type": "integer", "minimum": 0, "maximum": 23}
	listenPort := schema{"type": "integer", "minimum": 0, "maximum": 65535}
	attachmentHandle := schema{"type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment"}
	status := c.Type("Status", schema{
		"type":     "object",
		"required": []any{"power", "mode", "fan", "targetCelsius", "roomCelsius"},
		"properties": schema{
			"power":         schema{"type": "boolean"},
			"mode":          mode,
			"fan":           fanSpeed,
			"targetCelsius": schema{"type": "number"},
			"roomCelsius":   schema{"type": "number"},
		},
	})
	schedule := c.Type("Schedule", schema{
		"type":     "object",
		"required": []any{"days", "hours"},
		"properties": schema{
			"days":  schema{"type": "array", "items": day},
			"hours": schema{"type": "array", "items": hour},
		},
	})
	offline := c.Type("Offline", schema{
		"type":       "object",
		"properties": schema{"since": schema{"type": "string", "format": "date-time"}},
	})
	reading := c.Type("Reading", schema{
		"type":     "object",
		"required": []any{"at", "celsius", "mode", "fan", "alerts", "note"},
		"properties": schema{
			"at":      schema{"type": "string", "format": "date-time"},
			"celsius": schema{"type": "number"},
			"mode":    mode,
			"fan":     fanSpeed,
			"alerts":  schema{"type": "array", "items": alert},
			"note":    schema{"type": []any{"string", "null"}},
		},
	})

	everywhere := []string{"app", "taskbar", "cli", "mcp", "api"}
	controls := []string{"app", "cli", "mcp", "api"}
	setting := func(name string, property schema) schema {
		return schema{"type": "object", "required": []any{name}, "properties": schema{name: property}}
	}
	offlineOnly := map[string]schema{"Offline": offline}

	return c.
		Capability("aircon.status.get", catalog.Capability{
			Description: "Read the unit's power, mode, fan speed, target temperature and room temperature.",
			Audience:    everywhere,
			Access:      "public",
			Output:      status,
			Views:       map[string]catalog.OutputView{"power": {Select: "/power", ContentMediaType: "application/json"}},
			Failures:    offlineOnly,
			ReadOnly:    true,
			State:       status,
		}).
		Capability("aircon.power.set", catalog.Capability{
			Description: "Turn the unit on or off.",
			Audience:    everywhere,
			Access:      "public",
			Input:       setting("on", schema{"type": "boolean", "x-mcp-header": "On"}),
			Failures:    offlineOnly,
			Destructive: new(true),
			Idempotent:  new(true),
		}).
		Capability("aircon.mode.set", catalog.Capability{
			Description: "Choose how the unit runs.",
			Audience:    controls,
			Access:      "public",
			Input:       setting("mode", mode),
			Failures: map[string]schema{
				"Offline":    offline,
				"PoweredOff": {"type": "object", "description": "The unit must be on before its mode can change."},
			},
			Destructive: new(true),
			Idempotent:  new(true),
		}).
		Capability("aircon.temperature.check", catalog.Capability{
			Description: "Check whether the unit can use a target temperature.",
			Audience:    controls,
			Access:      "public",
			ReadOnly:    true,
			Input:       setting("celsius", schema{"type": "number"}),
			Output: schema{
				"type": "object", "required": []any{"passed", "celsius"},
				"properties": schema{"passed": schema{"type": "boolean"}, "celsius": schema{"type": "number"}},
			},
		}).
		Capability("aircon.temperature.set", catalog.Capability{
			Description: "Set the target temperature in degrees Celsius.",
			Audience:    controls,
			Access:      "public",
			Input:       setting("celsius", schema{"type": "number", "minimum": 16, "maximum": 31}),
			Failures:    offlineOnly,
			Destructive: new(true),
			Idempotent:  new(true),
		}).
		Capability("aircon.fan.set", catalog.Capability{
			Description: "Set the fan speed.",
			Audience:    controls,
			Access:      "public",
			Input:       setting("speed", fanSpeed),
			Failures:    offlineOnly,
			Destructive: new(true),
			Idempotent:  new(true),
		}).
		Capability("aircon.schedule.set", catalog.Capability{
			InputPropertyAudience: map[string][]string{"hours": {"app", "cli", "api"}},
			Description:           "Turn the unit on at each given hour, on each given day. The default hour is 7.",
			Audience:              controls,
			Access:                "admin",
			Input: schema{
				"type":     "object",
				"required": []any{"days"},
				"properties": schema{
					"days":  schema{"type": "array", "items": day},
					"hours": schema{"type": "array", "items": hour},
				},
			},
			Output:      schedule,
			Failures:    offlineOnly,
			Destructive: new(true),
			Idempotent:  new(true),
		}).
		Capability("aircon.status.export", catalog.Capability{
			Description: "Write the status to a JSON file. A cancelled call can still write the file.",
			Audience:    []string{"cli"},
			Access:      "public",
			Input:       schema{"type": "object", "required": []any{"path"}, "properties": schema{"path": schema{"type": "string"}}},
			Failures:    map[string]schema{"Offline": offline, "WriteFailed": {"type": "object"}},
		}).
		Capability("aircon.status.report", catalog.Capability{
			Description: "Give the status as plain text, one setting on each line.",
			Audience:    []string{"cli", "api"},
			Access:      "public",
			ReadOnly:    true,
			Output:      schema{"type": "string", "contentMediaType": "text/plain"},
			Views:       map[string]catalog.OutputView{"source": {Select: "", ContentMediaType: "text/plain"}},
			Failures:    map[string]schema{"Offline": offline},
		}).
		Capability("aircon.status.restore", catalog.Capability{
			Description: "Set the power, mode, fan speed and target temperature from a status, such as the value of aircon.status.get.",
			Audience:    []string{"cli", "api"},
			Access:      "public",
			Input:       setting("status", status),
			Failures:    offlineOnly,
			Destructive: new(true),
			Idempotent:  new(true),
		}).
		Capability("aircon.readings.list", catalog.Capability{
			Description: "List the readings of the unit, one each hour of the last day, the oldest first.",
			Audience:    controls,
			Access:      "public",
			ReadOnly:    true,
			Input: schema{"type": "object", "properties": schema{
				"limit":  schema{"type": "integer", "minimum": 1, "maximum": 10},
				"cursor": schema{"type": "string", "pattern": "^[0-9]+$"},
				"where":  c.Where(reading),
			}},
			Output: schema{
				"type":     "object",
				"required": []any{"items", "nextCursor"},
				"properties": schema{
					"items":      schema{"type": "array", "maxItems": 10, "items": reading},
					"nextCursor": schema{"type": []any{"string", "null"}},
				},
			},
		}).
		Capability("aircon.diagnostics.attach", catalog.Capability{
			Description: "Attach a binary diagnostic bundle to the unit and return its metadata.",
			Audience:    controls,
			Access:      "public",
			Input:       schema{"type": "object", "required": []any{"file"}, "properties": schema{"file": attachmentHandle}},
			Output: schema{
				"type":     "object",
				"required": []any{"name", "mediaType", "size", "sha256"},
				"properties": schema{
					"name":      schema{"type": "string"},
					"mediaType": schema{"type": "string"},
					"size":      schema{"type": "integer", "minimum": 0},
					"sha256":    schema{"type": "string"},
				},
			},
			Failures: map[string]schema{"AttachmentUnavailable": {"type": "object"}, "Offline": offline},
		}).
		Capability("aircon.diagnostics.capture", catalog.Capability{
			Description: "Capture a diagnostic snapshot as a retained attachment and return its handle.",
			Audience:    controls,
			Access:      "public",
			ReadOnly:    true,
			Output:      schema{"type": "object", "required": []any{"file"}, "properties": schema{"file": attachmentHandle}},
			Failures:    offlineOnly,
		}).
		Capability("aircon.server.run", catalog.Capability{
			Description: "Serve the unit to the command lines of other machines, until the program stops.",
			Audience:    []string{"cli"},
			Access:      "public",
			Input: schema{
				"type": "object",
				"properties": schema{
					"admin": schema{
						"type":     "object",
						"title":    "Admin",
						"required": []any{"token"},
						"properties": schema{
							"token":      schema{"type": "string", "description": "Bearer token required for admin capabilities."},
							"powerLimit": schema{"type": "integer", "minimum": 1, "description": "Maximum power changes per session."},
						},
					},
					"capnp": listenPort,
					"port":  listenPort,
				},
			},
		}).
		Capability("aircon.mcp.serve", catalog.Capability{
			Description: "Serve the unit to one agent through standard input and output.",
			Audience:    []string{"cli"},
			Access:      "public",
			Input:       schema{"type": "object", "properties": schema{"textOnly": schema{"type": "boolean"}}},
		}).
		Capability("aircon.firmware.update", catalog.Capability{
			Description: "Install the latest firmware. The unit restarts and is offline for about a minute.",
			Audience:    []string{"app"},
			Access:      "public",
			Failures: map[string]schema{
				"Offline":  offline,
				"UpToDate": {"type": "object", "required": []any{"version"}, "properties": schema{"version": schema{"type": "string"}}},
			},
		}).
		Event("aircon.status.changed", catalog.Event{
			Description: "The status of the unit changed.",
			Audience:    everywhere,
			Access:      "admin",
			Input:       schema{"type": "object", "properties": schema{}},
			Payload:     status,
		})
}

func main() {
	text, err := airconCatalog().Render()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Print(text)
}
