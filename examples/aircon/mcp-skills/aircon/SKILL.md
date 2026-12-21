---
name: aircon
description: Control the air conditioner with the aircon tools of its MCP server. Use it when the user asks to read the status of the unit, or to change its power, mode, fan speed, target temperature or schedule.
---

# Air conditioner

1. Call `aircon_status_get` first. It gives the power, the mode, the fan speed, the target temperature and the room temperature.
2. If the unit is off and the user wants to change the mode, call `aircon_power_set` with `on: true` first. `aircon_mode_set` fails with `PoweredOff` when the unit is off.
3. Change only what the user asks for: `aircon_mode_set`, `aircon_fan_set` or `aircon_temperature_set`.
4. Call `aircon_status_get` again, and tell the user the new status.

Each tool fails with `Offline` when the unit does not answer. Then tell the user, and do not try again at once.

See [the tools](references/tools.md) for the values that each tool takes.
