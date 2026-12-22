"""The air-conditioner catalog of `aircon.pkl`, written with the Python catalog library. Run it to write the catalog.

The test puts `packages/catalog/python` on `PYTHONPATH`.
"""

import sys

from acid_cat_catalog import Catalog, Schema


def aircon_catalog() -> Catalog:
    catalog = Catalog(
        scopes=["admin"],
        title="Living-room air conditioner",
        description="Control and monitor one split-unit air conditioner on the home network.",
    )

    catalog.target(
        "app",
        description="The phone, desktop and web apps that people use.",
        surfaces=["typescript", "rust", "go", "webmcp", "acme:swift", "acme:kotlin"],
    )
    catalog.target(
        "taskbar",
        description="A desktop taskbar widget showing the status and a power toggle.",
        surfaces=["typescript"],
    )
    catalog.target(
        "cli",
        surfaces=["cli"],
        options={
            "cli": {
                "preferredViews": {"aircon.status.report": ["source"]},
                "aliases": {
                    "status": {"capability": "aircon.status.get"},
                    "--on": {"capability": "aircon.power.set", "input": {"on": True}},
                    "--off": {"capability": "aircon.power.set", "input": {"on": False}},
                    "aircon power": {"capability": "aircon.power.set"},
                    "follow": {"event": "aircon.status.changed"},
                    "fan": {"capability": "aircon.fan.set"},
                    "fan auto": {"capability": "aircon.fan.set", "input": {"speed": "auto"}},
                    "fan high": {"capability": "aircon.fan.set", "input": {"speed": "high"}},
                    "serve": {"capability": "aircon.server.run"},
                    "mcp": {"capability": "aircon.mcp.serve"},
                    "export": {"capability": "aircon.status.export", "arguments": ["path"]},
                    "report": {"capability": "aircon.status.report"},
                    "export report": {"capability": "aircon.status.report"},
                    "restore": {"capability": "aircon.status.restore"},
                    "readings": {"capability": "aircon.readings.list"},
                },
                "flagSets": {
                    "aircon.server.run": {
                        "admin": {"primary": "token"},
                    }
                },
                "default": "status",
                "generic": {"help": False},
            }
        },
    )
    catalog.target("mcp", description="Agents, through an MCP server.", surfaces=["mcp"], options={"mcp": {"skills": ["aircon"]}})
    catalog.target("api", description="Home-automation systems and scripts.", surfaces=["http", "capnp"])

    mode = catalog.type("Mode", {"enum": ["cool", "heat", "dry", "fan", "auto"]})
    fan_speed = catalog.type("FanSpeed", {"enum": ["auto", "low", "medium", "high"]})
    day = catalog.type("Day", {"enum": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]})
    alert = catalog.type("Alert", {"enum": ["filter", "frost"]})
    hour = {"type": "integer", "minimum": 0, "maximum": 23}
    listen_port = {"type": "integer", "minimum": 0, "maximum": 65535}
    attachment_handle = {"type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment"}
    status = catalog.type(
        "Status",
        {
            "type": "object",
            "required": ["power", "mode", "fan", "targetCelsius", "roomCelsius"],
            "properties": {
                "power": {"type": "boolean"},
                "mode": mode,
                "fan": fan_speed,
                "targetCelsius": {"type": "number"},
                "roomCelsius": {"type": "number"},
            },
        },
    )
    schedule = catalog.type(
        "Schedule",
        {
            "type": "object",
            "required": ["days", "hours"],
            "properties": {"days": {"type": "array", "items": day}, "hours": {"type": "array", "items": hour}},
        },
    )
    offline = catalog.type(
        "Offline",
        {"type": "object", "properties": {"since": {"type": "string", "format": "date-time"}}},
    )
    reading = catalog.type(
        "Reading",
        {
            "type": "object",
            "required": ["at", "celsius", "mode", "fan", "alerts", "note"],
            "properties": {
                "at": {"type": "string", "format": "date-time"},
                "celsius": {"type": "number"},
                "mode": mode,
                "fan": fan_speed,
                "alerts": {"type": "array", "items": alert},
                "note": {"type": ["string", "null"]},
            },
        },
    )

    everywhere = ["app", "taskbar", "cli", "mcp", "api"]
    controls = ["app", "cli", "mcp", "api"]

    def setting(name: str, prop: Schema) -> Schema:
        return {"type": "object", "required": [name], "properties": {name: prop}}

    catalog.capability(
        "aircon.status.get",
        description="Read the unit's power, mode, fan speed, target temperature and room temperature.",
        audience=everywhere,
        access="public",
        output=status,
        views={"power": {"select": "/power", "contentMediaType": "application/json"}},
        failures={"Offline": offline},
        read_only=True,
        state=status,
    )
    catalog.capability(
        "aircon.power.set",
        description="Turn the unit on or off.",
        audience=everywhere,
        access="public",
        input=setting("on", {"type": "boolean", "x-mcp-header": "On"}),
        failures={"Offline": offline},
        destructive=True,
        idempotent=True,
    )
    catalog.capability(
        "aircon.mode.set",
        description="Choose how the unit runs.",
        audience=controls,
        access="public",
        input=setting("mode", mode),
        failures={
            "Offline": offline,
            "PoweredOff": {"type": "object", "description": "The unit must be on before its mode can change."},
        },
        destructive=True,
        idempotent=True,
    )
    catalog.capability(
        "aircon.temperature.check",
        description="Check whether the unit can use a target temperature.",
        audience=controls,
        access="public",
        read_only=True,
        input=setting("celsius", {"type": "number"}),
        output={
            "type": "object", "required": ["passed", "celsius"],
            "properties": {"passed": {"type": "boolean"}, "celsius": {"type": "number"}},
        },
    )
    catalog.capability(
        "aircon.temperature.set",
        description="Set the target temperature in degrees Celsius.",
        audience=controls,
        access="public",
        input=setting("celsius", {"type": "number", "minimum": 16, "maximum": 31}),
        failures={"Offline": offline},
        destructive=True,
        idempotent=True,
    )
    catalog.capability(
        "aircon.fan.set",
        description="Set the fan speed.",
        audience=controls,
        access="public",
        input=setting("speed", fan_speed),
        failures={"Offline": offline},
        destructive=True,
        idempotent=True,
    )
    catalog.capability(
        "aircon.schedule.set",
        input_property_audience={"hours": ["app", "cli", "api"]},
        description="Turn the unit on at each given hour, on each given day. The default hour is 7.",
        audience=controls,
        access="admin",
        input={
            "type": "object",
            "required": ["days"],
            "properties": {"days": {"type": "array", "items": day}, "hours": {"type": "array", "items": hour}},
        },
        output=schedule,
        failures={"Offline": offline},
        destructive=True,
        idempotent=True,
    )
    catalog.capability(
        "aircon.status.export",
        description="Write the status to a JSON file. A cancelled call can still write the file.",
        audience=["cli"],
        access="public",
        input={"type": "object", "required": ["path"], "properties": {"path": {"type": "string"}}},
        failures={"Offline": offline, "WriteFailed": {"type": "object"}},
    )
    catalog.capability(
        "aircon.status.report",
        description="Give the status as plain text, one setting on each line.",
        audience=["cli", "api"],
        access="public",
        read_only=True,
        output={"type": "string", "contentMediaType": "text/plain"},
        views={"source": {"select": "", "contentMediaType": "text/plain"}},
        failures={"Offline": offline},
    )
    catalog.capability(
        "aircon.status.restore",
        description="Set the power, mode, fan speed and target temperature from a status, such as the value of aircon.status.get.",
        audience=["cli", "api"],
        access="public",
        input=setting("status", status),
        failures={"Offline": offline},
        destructive=True,
        idempotent=True,
    )
    catalog.capability(
        "aircon.readings.list",
        description="List the readings of the unit, one each hour of the last day, the oldest first.",
        audience=controls,
        access="public",
        read_only=True,
        input={
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": 10},
                "cursor": {"type": "string", "pattern": "^[0-9]+$"},
                "where": catalog.where(reading),
            },
        },
        output={
            "type": "object",
            "required": ["items", "nextCursor"],
            "properties": {"items": {"type": "array", "maxItems": 10, "items": reading}, "nextCursor": {"type": ["string", "null"]}},
        },
    )
    catalog.capability(
        "aircon.diagnostics.attach",
        description="Attach a binary diagnostic bundle to the unit and return its metadata.",
        audience=controls,
        access="public",
        input={"type": "object", "required": ["file"], "properties": {"file": attachment_handle}},
        output={
            "type": "object",
            "required": ["name", "mediaType", "size", "sha256"],
            "properties": {
                "name": {"type": "string"},
                "mediaType": {"type": "string"},
                "size": {"type": "integer", "minimum": 0},
                "sha256": {"type": "string"},
            },
        },
        failures={"AttachmentUnavailable": {"type": "object"}, "Offline": offline},
    )
    catalog.capability(
        "aircon.diagnostics.capture",
        description="Capture a diagnostic snapshot as a retained attachment and return its handle.",
        audience=controls,
        access="public",
        read_only=True,
        output={"type": "object", "required": ["file"], "properties": {"file": attachment_handle}},
        failures={"Offline": offline},
    )
    catalog.capability(
        "aircon.server.run",
        description="Serve the unit to the command lines of other machines, until the program stops.",
        audience=["cli"],
        access="public",
        input={
            "type": "object",
            "properties": {
                "admin": {
                    "type": "object",
                    "title": "Admin",
                    "required": ["token"],
                    "properties": {
                        "token": {"type": "string", "description": "Bearer token required for admin capabilities."},
                        "powerLimit": {"type": "integer", "minimum": 1, "description": "Maximum power changes per session."},
                    },
                },
                "capnp": listen_port,
                "port": listen_port,
            },
        },
    )
    catalog.capability(
        "aircon.mcp.serve",
        description="Serve the unit to one agent through standard input and output.",
        audience=["cli"],
        access="public",
        input={"type": "object", "properties": {"textOnly": {"type": "boolean"}}},
    )
    catalog.capability(
        "aircon.firmware.update",
        description="Install the latest firmware. The unit restarts and is offline for about a minute.",
        audience=["app"],
        access="public",
        failures={"Offline": offline, "UpToDate": {"type": "object", "required": ["version"], "properties": {"version": {"type": "string"}}}},
    )
    catalog.event(
        "aircon.status.changed",
        description="The status of the unit changed.",
        audience=everywhere,
        access="admin",
        input={"type": "object", "properties": {}},
        payload=status,
    )
    return catalog


if __name__ == "__main__":
    sys.stdout.write(aircon_catalog().render())
