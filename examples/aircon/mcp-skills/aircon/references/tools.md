# The tools of the air conditioner

| Tool | Input |
| --- | --- |
| `aircon_status_get` | Nothing. |
| `aircon_power_set` | `on`: `true` or `false`. |
| `aircon_mode_set` | `mode`: `cool`, `heat`, `dry`, `fan` or `auto`. |
| `aircon_fan_set` | `speed`: `auto`, `low`, `medium` or `high`. |
| `aircon_temperature_check` | Check `celsius` without changing the unit. Read `passed` in the report even when `isError` is true. |
| `aircon_temperature_set` | `celsius`: a number from 16 to 31. |
| `aircon_schedule_set` | The days, and the hour. The default hour is 7. |

The event `aircon.status.changed` gives the new status after each change.
