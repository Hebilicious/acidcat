# The tools of the air conditioner

| Tool | Input |
| --- | --- |
| `aircon.status.get` | Nothing. |
| `aircon.power.set` | `on`: `true` or `false`. |
| `aircon.mode.set` | `mode`: `cool`, `heat`, `dry`, `fan` or `auto`. |
| `aircon.fan.set` | `speed`: `auto`, `low`, `medium` or `high`. |
| `aircon.temperature.check` | Check `celsius` without changing the unit. Read `passed` in the report even when `isError` is true. |
| `aircon.temperature.set` | `celsius`: a number from 16 to 31. |
| `aircon.schedule.set` | The days, and the hour. The default hour is 7. |

The event `aircon.status.changed` gives the new status after each change.
