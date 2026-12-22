package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Hebilicious/acidcat/examples/aircon/core-go/acidcatgen"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/cli"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/mcp"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
	"github.com/Hebilicious/acidcat/packages/core-go/verdict"
)

type changeSub struct {
	ch      chan acidcatgen.Status
	mu      sync.Mutex
	skipped bool
}

type Unit struct {
	status        *acidcat.Watch[acidcatgen.Status]
	online        *acidcat.Watch[acidcat.Availability]
	firmware      string
	adminToken    string
	hasAdminToken bool
	powerLimit    int
	powerChanges  *atomic.Int64
	role          string

	mu       *sync.Mutex
	schedule *acidcatgen.Schedule
	subs     map[*changeSub]struct{}
	files    bool
}

func newUnit(files bool) *Unit {
	sched := acidcatgen.Schedule{Days: []acidcatgen.Day{}, Hours: []int64{}}
	return &Unit{
		status: acidcat.NewWatch(acidcatgen.Status{
			Power:         false,
			Mode:          acidcatgen.ModeCool,
			Fan:           acidcatgen.FanSpeedAuto,
			TargetCelsius: 22,
			RoomCelsius:   25,
		}),
		online:       acidcat.NewWatch(acidcat.Available()),
		firmware:     "1.0.0",
		powerChanges: &atomic.Int64{},
		mu:           &sync.Mutex{},
		schedule:     &sched,
		subs:         map[*changeSub]struct{}{},
		files:        files,
	}
}

func (u *Unit) withRequest(adminToken string, hasAdminToken bool, powerLimit int, role string) *Unit {
	copied := *u
	copied.adminToken = adminToken
	copied.hasAdminToken = hasAdminToken
	copied.powerLimit = powerLimit
	copied.role = role
	return &copied
}

func (u *Unit) isOnline() bool {
	return u.online.Get().Available
}

func (u *Unit) setOnline(online bool) {
	if online {
		u.online.Set(acidcat.Available())
	} else {
		u.online.Set(acidcat.Unavailable("The unit is offline."))
	}
}

func (u *Unit) subscribeChanges() *changeSub {
	sub := &changeSub{ch: make(chan acidcatgen.Status, 256)}
	u.mu.Lock()
	u.subs[sub] = struct{}{}
	u.mu.Unlock()
	return sub
}

func (u *Unit) unsubscribeChanges(sub *changeSub) {
	u.mu.Lock()
	delete(u.subs, sub)
	u.mu.Unlock()
}

func (u *Unit) subscriberCount() int {
	u.mu.Lock()
	defer u.mu.Unlock()
	return len(u.subs)
}

func (u *Unit) change(update func(*acidcatgen.Status)) error {
	if !u.isOnline() {
		return acidcat.Fail(acidcatgen.Offline{})
	}
	u.mu.Lock()
	before := u.status.Get()
	after := before
	update(&after)
	if after == before {
		u.mu.Unlock()
		return nil
	}
	u.status.Set(after)
	for sub := range u.subs {
		select {
		case sub.ch <- after:
		default:
			sub.mu.Lock()
			sub.skipped = true
			sub.mu.Unlock()
		}
	}
	u.mu.Unlock()
	return nil
}

func writeStatusFile(u *Unit, path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil || !u.files || os.WriteFile(path, data, 0o600) != nil {
		return acidcat.Fail(acidcatgen.WriteFailed{})
	}
	return nil
}

func airconBindings() *capnpapi.Bindings {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		panic("cannot determine aircon path")
	}
	data, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "acidcatgen", "aircon.bindings.json"))
	if err != nil {
		panic(fmt.Sprintf("aircon bindings can be read: %v", err))
	}
	bindings, err := capnpapi.ParseBindings(data, "api")
	if err != nil {
		panic(fmt.Sprintf("aircon bindings can be parsed: %v", err))
	}
	return bindings
}

func airconSkill() acidcat.Skill {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		panic("cannot determine aircon path")
	}
	dir := filepath.Join(filepath.Dir(file), "..", "mcp-skills", "aircon")
	skill, err := acidcat.ReadSkillDir("aircon", dir)
	if err != nil {
		panic(fmt.Sprintf("the files of the skill aircon can be read: %v", err))
	}
	return skill
}

func requireAdmin(purpose string) acidcat.Guard[*Unit] {
	return func(u *Unit) *acidcat.CallFailure {
		if !u.hasAdminToken {
			return nil
		}
		if u.role == "" {
			return acidcat.NewCallFailure(acidcat.KindUnauthenticated, "Authentication required"+purpose+".")
		}
		if u.role != u.adminToken {
			return acidcat.NewCallFailure(acidcat.KindForbidden, "Admin token required"+purpose+".")
		}
		return nil
	}
}

func addServing(app *acidcat.App[*Unit]) *acidcat.App[*Unit] {
	scopes := acidcatgen.Scopes[*Unit]{Admin: requireAdmin("")}
	return scopes.Apply(app).Guard("aircon.power.set", requireAdmin(" to change power")).
		Skill(airconSkill()).
		Capability(
			acidcatgen.AirconServerRun[*Unit]().
				FinishAfterCancel().
				Run(func(ctx context.Context, in acidcatgen.AirconServerRunInput, call *acidcat.Call[*Unit, acidcat.NoFailure]) (acidcat.NoOutput, error) {
					opts := httpapi.DefaultOptions()
					opts.Target = "api"
					opts.Base = "/api"
					opts.Attachments = &httpapi.AttachmentsOptions{Store: acidcat.NewMemoryAttachmentStore()}
					opts.CapnpBindings = airconBindings()
					var apiSurf *httpapi.Surface[*Unit]
					adminToken, hasAdminToken := os.LookupEnv("AIRCON_ADMIN_TOKEN")
					powerLimit, _ := strconv.Atoi(os.Getenv("AIRCON_POWER_LIMIT"))
					if in.Admin != nil {
						adminToken = in.Admin.Token
						hasAdminToken = true
						if in.Admin.PowerLimit != nil {
							powerLimit = int(*in.Admin.PowerLimit)
						}
					}
					baseUnit := call.Context()
					if hasAdminToken {
						apiSurf = httpapi.WithRequestContext(call.Application(), func(r *http.Request) (*Unit, *remote.Refusal) {
							auth := r.Header.Get("Authorization")
							role := ""
							if strings.HasPrefix(auth, "Bearer ") {
								role = strings.TrimPrefix(auth, "Bearer ")
							}
							return baseUnit.withRequest(adminToken, true, powerLimit, role), nil
						}, opts).AttachmentOwnerFromContext(func(u *Unit) string {
							if u.role == u.adminToken {
								return "admin"
							}
							return ""
						})
					} else {
						apiSurf = httpapi.NewSurface(call.Application(), call.Context(), opts)
					}
					apiSurf = apiSurf.OnResponse(func(headers http.Header, r *http.Request, status int, _ *Unit) {
						if id := r.Header.Get("X-Request-Id"); id != "" {
							headers.Set("X-Request-Id", id)
						}
						if status == http.StatusUnauthorized {
							headers.Set("WWW-Authenticate", `Bearer realm="aircon"`)
						}
					})
					routes := []remote.Route{{Prefix: "/api", Handler: apiSurf}}
					listen := remote.Listen{Address: "0.0.0.0:0"}
					if sock := os.Getenv("AIRCON_SOCKET"); sock != "" {
						listen = remote.Listen{UnixSocket: sock}
					} else if in.Port != nil {
						listen = remote.Listen{Address: fmt.Sprintf("0.0.0.0:%d", *in.Port)}
					}
					var rpc *capnpapi.Served
					if in.Capnp != nil {
						server := capnpapi.NewServer(call.Application(), capnpapi.ServerOptions[*Unit]{
							Target:      "api",
							Attachments: &capnpapi.AttachmentsOptions{Store: opts.Attachments.Store},
							Authenticate: func(_ context.Context, auth capnpapi.AuthRequest) (*Unit, *capnpapi.AuthRefusal, error) {
								return baseUnit.withRequest(adminToken, hasAdminToken, powerLimit, auth.BearerToken), nil, nil
							},
						})
						var err error
						rpc, err = capnpapi.Serve(server, capnpapi.ServeOptions{Address: fmt.Sprintf("127.0.0.1:%d", *in.Capnp)})
						if err != nil {
							return acidcat.NoOutput{}, err
						}
						defer rpc.Close(context.Background())
					}
					err := remote.ServeUntilCancelled(ctx, listen, routes, func(url string) {
						fmt.Fprintf(os.Stderr, "%s/api\n", url)
						if rpc != nil {
							fmt.Fprintf(os.Stderr, "capnp://%s\n", rpc.Address)
						}
					})
					if err != nil {
						return acidcat.NoOutput{}, err
					}
					return acidcat.NoOutput{}, nil
				}),
		).
		Capability(
			acidcatgen.AirconMcpServe[*Unit]().
				FinishAfterCancel().
				Run(func(ctx context.Context, in acidcatgen.AirconMcpServeInput, call *acidcat.Call[*Unit, acidcat.NoFailure]) (acidcat.NoOutput, error) {
					opts := mcp.NewStdioOptions("aircon", "0.1.0")
					opts.Ctx = ctx
					if in.TextOnly != nil {
						opts.TextOnly = *in.TextOnly
					}
					opts.Attachments = &mcp.AttachmentsOptions{Store: acidcat.NewMemoryAttachmentStore()}
					mcp.ServeStdio(call.Application(), call.Context(), opts)
					return acidcat.NoOutput{}, nil
				}),
		)
}

func makeReadings() []acidcatgen.Reading {
	modes := []acidcatgen.Mode{acidcatgen.ModeCool, acidcatgen.ModeHeat, acidcatgen.ModeDry, acidcatgen.ModeFan, acidcatgen.ModeAuto}
	fans := []acidcatgen.FanSpeed{acidcatgen.FanSpeedAuto, acidcatgen.FanSpeedLow, acidcatgen.FanSpeedMedium, acidcatgen.FanSpeedHigh}
	out := make([]acidcatgen.Reading, 24)
	for hour := range 24 {
		alerts := []acidcatgen.Alert{}
		if hour%6 == 0 {
			alerts = append(alerts, acidcatgen.AlertFilter)
		}
		if hour%4 == 0 {
			alerts = append(alerts, acidcatgen.AlertFrost)
		}
		note := acidcat.Null[string]()
		if hour%8 == 0 {
			note = acidcat.Some("defrost")
		}
		out[hour] = acidcatgen.Reading{
			At:      fmt.Sprintf("2026-01-01T%02d:00:00Z", hour),
			Celsius: 20 + float64(hour%6)/2,
			Mode:    modes[hour%len(modes)],
			Fan:     fans[hour%len(fans)],
			Alerts:  alerts,
			Note:    note,
		}
	}
	return out
}

func keepsReading(item acidcatgen.AirconReadingsListInputWhereItem, r acidcatgen.Reading) bool {
	switch f := item.Filter.(type) {
	case acidcatgen.AirconReadingsListInputWhereItemAlerts:
		return acidcat.KeepsList(f.Op, f.Values, r.Alerts)
	case acidcatgen.AirconReadingsListInputWhereItemAt:
		return acidcat.Keeps(f.Op, f.Values, r.At)
	case acidcatgen.AirconReadingsListInputWhereItemCelsius:
		return acidcat.Keeps(f.Op, f.Values, r.Celsius)
	case acidcatgen.AirconReadingsListInputWhereItemFan:
		return acidcat.Keeps(f.Op, f.Values, r.Fan)
	case acidcatgen.AirconReadingsListInputWhereItemMode:
		return acidcat.Keeps(f.Op, f.Values, r.Mode)
	case acidcatgen.AirconReadingsListInputWhereItemNote:
		return acidcat.Keeps(f.Op, f.Values, r.Note)
	default:
		return false
	}
}

func formatFloat(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}

func reportText(s acidcatgen.Status) string {
	power := "off"
	if s.Power {
		power = "on"
	}
	return fmt.Sprintf("power: %s\nmode: %s\nfan: %s\ntarget: %s°C\nroom: %s°C\n",
		power, s.Mode, s.Fan, formatFloat(s.TargetCelsius), formatFloat(s.RoomCelsius))
}

func statusText(s acidcatgen.Status, ui *cli.CLIUI) string {
	power := "off"
	if s.Power {
		power = "on"
	}
	return fmt.Sprintf("%s · %s · fan %s · target %s°C · room %s°C",
		ui.Bold(power), s.Mode, s.Fan, formatFloat(s.TargetCelsius), formatFloat(s.RoomCelsius))
}

func airconApp() (*acidcat.App[*Unit], *cli.CLIOutput) {
	statusGet := acidcatgen.AirconStatusGet(func(u *Unit) *acidcat.Watcher[acidcatgen.Status] {
		return u.status.Subscribe()
	}).Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcatgen.Status, error) {
		if !call.Context().isOnline() {
			return acidcatgen.Status{}, call.Fail(acidcatgen.Offline{})
		}
		return call.Context().status.Get(), nil
	})

	statusChanged := acidcatgen.AirconStatusChanged[*Unit]().TrySubscribe(
		func(_ context.Context, _ acidcatgen.AirconStatusChangedInput, sub *acidcat.Subscription[*Unit]) (func(context.Context, func(acidcat.Emitted[acidcatgen.Status]) error) error, error) {
			chSub := sub.Context().subscribeChanges()
			return func(ctx context.Context, emit func(acidcat.Emitted[acidcatgen.Status]) error) error {
				defer sub.Context().unsubscribeChanges(chSub)
				for {
					select {
					case <-ctx.Done():
						return nil
					case s := <-chSub.ch:
						chSub.mu.Lock()
						skipped := chSub.skipped
						chSub.skipped = false
						chSub.mu.Unlock()
						em := acidcat.Emit(s)
						if skipped {
							em = em.Truncated()
						}
						if err := emit(em); err != nil {
							return err
						}
					}
				}
			}, nil
		},
	)

	formats := cli.NewCLIFormats()
	cli.FormatCapability(formats, "aircon.status.get", statusText)
	cli.FormatFailureTag(formats, "Offline", func(f acidcatgen.Offline, ui *cli.CLIUI) string {
		since := ""
		if f.Since != nil {
			since = " since " + *f.Since
		}
		return ui.Error("offline") + since
	})
	cli.FormatEvent(formats, "aircon.status.changed", statusText)

	output := cli.NewCLIOutput().
		DefaultForm(cli.OutputDefaultAuto).
		Values([]string{"--output", "-o"}, []cli.OutputValue{
			{Value: "human", Form: cli.OutputFormHuman},
			{Value: "json", Form: cli.OutputFormJSON},
		}).
		Switch([]string{"--json"}, cli.OutputFormJSON).
		Formats(formats)

	app := acidcatgen.Application[*Unit]().
		Capability(statusGet).
		Capability(
			acidcatgen.AirconTemperatureCheck[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconTemperatureCheckInput, _ *acidcat.Call[*Unit, acidcat.NoFailure]) (acidcatgen.AirconTemperatureCheckOutput, error) {
				report := acidcatgen.AirconTemperatureCheckOutput{Celsius: in.Celsius, Passed: in.Celsius >= 16 && in.Celsius <= 31}
				if !report.Passed {
					return verdict.Negative(report)
				}
				return verdict.Positive(report)
			}),
		).
		Capability(
			acidcatgen.AirconStatusReport[*Unit]().Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcatgen.AirconStatusReportOutput, error) {
				if !call.Context().isOnline() {
					return "", call.Fail(acidcatgen.Offline{})
				}
				return reportText(call.Context().status.Get()), nil
			}),
		).
		Capability(
			acidcatgen.AirconStatusRestore[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconStatusRestoreInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcat.NoOutput, error) {
				return acidcat.NoOutput{}, call.Context().change(func(s *acidcatgen.Status) {
					room := s.RoomCelsius
					*s = in.Status
					s.RoomCelsius = room
				})
			}),
		).
		Capability(
			acidcatgen.AirconReadingsList[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconReadingsListInput, _ *acidcat.Call[*Unit, acidcat.NoFailure]) (acidcatgen.AirconReadingsListOutput, error) {
				all := makeReadings()
				filtered := make([]acidcatgen.Reading, 0, len(all))
				for _, r := range all {
					keep := true
					for _, f := range in.Where {
						if !keepsReading(f, r) {
							keep = false
							break
						}
					}
					if keep {
						filtered = append(filtered, r)
					}
				}
				first := 0
				if in.Cursor != nil {
					if parsed, err := strconv.Atoi(*in.Cursor); err == nil && parsed >= 0 {
						first = parsed
					} else {
						first = len(filtered)
					}
				}
				limit := 10
				if in.Limit != nil {
					limit = int(*in.Limit)
				}
				if first > len(filtered) {
					first = len(filtered)
				}
				end := first + limit
				if end > len(filtered) {
					end = len(filtered)
				}
				items := append([]acidcatgen.Reading{}, filtered[first:end]...)
				next := acidcat.Null[string]()
				if first+limit < len(filtered) {
					next = acidcat.Some(strconv.Itoa(first + limit))
				}
				return acidcatgen.AirconReadingsListOutput{Items: items, NextCursor: next}, nil
			}),
		).
		Capability(
			acidcatgen.AirconDiagnosticsAttach[*Unit]().Run(func(ctx context.Context, in acidcatgen.AirconDiagnosticsAttachInput, call *acidcat.Call[*Unit, acidcatgen.FailureAttachmentUnavailableOrOffline]) (acidcatgen.AirconDiagnosticsAttachOutput, error) {
				if !call.Context().isOnline() {
					return acidcatgen.AirconDiagnosticsAttachOutput{}, call.Fail(acidcatgen.Offline{})
				}
				att, err := call.Attachments().Get(ctx, in.File)
				if err != nil {
					return acidcatgen.AirconDiagnosticsAttachOutput{}, err
				}
				if att == nil {
					return acidcatgen.AirconDiagnosticsAttachOutput{}, call.Fail(acidcatgen.AttachmentUnavailable{})
				}
				defer att.Body.Close()
				raw, err := io.ReadAll(att.Body)
				if err != nil {
					return acidcatgen.AirconDiagnosticsAttachOutput{}, err
				}
				return acidcatgen.AirconDiagnosticsAttachOutput{
					Name:      att.Name,
					MediaType: att.MediaType,
					Size:      int64(len(raw)),
					Sha256:    att.SHA256,
				}, nil
			}),
		).
		Capability(
			acidcatgen.AirconDiagnosticsCapture[*Unit]().Run(func(ctx context.Context, _ acidcat.NoInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcatgen.AirconDiagnosticsCaptureOutput, error) {
				if !call.Context().isOnline() {
					return acidcatgen.AirconDiagnosticsCaptureOutput{}, call.Fail(acidcatgen.Offline{})
				}
				raw := []byte(reportText(call.Context().status.Get()))
				n := int64(len(raw))
				meta, err := call.Attachments().Put(ctx, acidcat.AttachmentPutInput{
					Name:      "diagnostics.txt",
					MediaType: "text/plain",
					Body:      bytes.NewReader(raw),
					Size:      &n,
				})
				if err != nil {
					return acidcatgen.AirconDiagnosticsCaptureOutput{}, err
				}
				return acidcatgen.AirconDiagnosticsCaptureOutput{File: meta.Handle}, nil
			}),
		).
		Capability(
			acidcatgen.AirconPowerSet[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconPowerSetInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcat.NoOutput, error) {
				u := call.Context()
				if u.hasAdminToken {
					if u.powerLimit > 0 && int(u.powerChanges.Add(1)) > u.powerLimit {
						return acidcat.NoOutput{}, acidcat.NewCallFailure(acidcat.KindRateLimited, "Power change rate limit exceeded.").WithRetryAfterSeconds(60)
					}
				}
				return acidcat.NoOutput{}, u.change(func(s *acidcatgen.Status) { s.Power = in.On })
			}),
		).
		Capability(
			acidcatgen.AirconModeSet[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconModeSetInput, call *acidcat.Call[*Unit, acidcatgen.FailureOfflineOrPoweredOff]) (acidcat.NoOutput, error) {
				if !call.Context().status.Get().Power {
					return acidcat.NoOutput{}, call.Fail(acidcatgen.PoweredOff{})
				}
				return acidcat.NoOutput{}, call.Context().change(func(s *acidcatgen.Status) { s.Mode = in.Mode })
			}),
		).
		Capability(
			acidcatgen.AirconTemperatureSet[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconTemperatureSetInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcat.NoOutput, error) {
				return acidcat.NoOutput{}, call.Context().change(func(s *acidcatgen.Status) { s.TargetCelsius = in.Celsius })
			}),
		).
		Capability(
			acidcatgen.AirconFanSet[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconFanSetInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcat.NoOutput, error) {
				return acidcat.NoOutput{}, call.Context().change(func(s *acidcatgen.Status) { s.Fan = in.Speed })
			}),
		).
		Capability(
			acidcatgen.AirconScheduleSet[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconScheduleSetInput, call *acidcat.Call[*Unit, acidcatgen.FailureOffline]) (acidcatgen.Schedule, error) {
				if !call.Context().isOnline() {
					return acidcatgen.Schedule{}, call.Fail(acidcatgen.Offline{})
				}
				hours := in.Hours
				if hours == nil {
					hours = []int64{7}
				}
				schedule := acidcatgen.Schedule{Days: in.Days, Hours: hours}
				call.Context().mu.Lock()
				*call.Context().schedule = schedule
				call.Context().mu.Unlock()
				return schedule, nil
			}),
		).
		Capability(
			acidcatgen.AirconStatusExport[*Unit]().Run(func(_ context.Context, in acidcatgen.AirconStatusExportInput, call *acidcat.Call[*Unit, acidcatgen.FailureOfflineOrWriteFailed]) (acidcat.NoOutput, error) {
				if !call.Context().isOnline() {
					return acidcat.NoOutput{}, call.Fail(acidcatgen.Offline{})
				}
				return acidcat.NoOutput{}, writeStatusFile(call.Context(), in.Path, call.Context().status.Get())
			}),
		).
		Capability(
			acidcatgen.AirconFirmwareUpdate[*Unit]().
				Availability(func(u *Unit) *acidcat.Watcher[acidcat.Availability] {
					return u.online.Subscribe()
				}).
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*Unit, acidcatgen.FailureOfflineOrUpToDate]) (acidcat.NoOutput, error) {
					return acidcat.NoOutput{}, call.Fail(acidcatgen.UpToDate{Version: call.Context().firmware})
				}),
		).
		Event(statusChanged)

	return addServing(app), output
}
func buildAircon() (*acidcat.Application[*Unit], *cli.CLIOutput) {
	app, output := airconApp()
	built, err := app.Build()
	if err != nil {
		panic(fmt.Sprintf("the air conditioner does not conform: %v", err))
	}
	return built, output
}

func buildForwarded(provider acidcat.Provider) *acidcat.Application[*Unit] {
	app := acidcatgen.Application[*Unit]().
		Capability(
			acidcatgen.AirconStatusExport[*Unit]().Run(func(ctx context.Context, in acidcatgen.AirconStatusExportInput, call *acidcat.Call[*Unit, acidcatgen.FailureOfflineOrWriteFailed]) (acidcat.NoOutput, error) {
				outcome := provider.Invoke(ctx, "aircon.status.get", map[string]any{})
				switch outcome.Kind {
				case acidcat.OutcomeValue:
					return acidcat.NoOutput{}, writeStatusFile(call.Context(), in.Path, outcome.Value)
				case acidcat.OutcomeFailure:
					return acidcat.NoOutput{}, call.Fail(acidcatgen.Offline{})
				case acidcat.OutcomeCallFailure:
					return acidcat.NoOutput{}, call.FailCall(outcome.CallFailure.Kind, outcome.CallFailure.Message)
				default:
					return acidcat.NoOutput{}, acidcat.NewDefect("unknown outcome")
				}
			}),
		)
	built, err := addServing(app).
		ForwardRest(acidcatgen.Declarations[*Unit](), func(*Unit) acidcat.Provider { return provider }).
		Build()
	if err != nil {
		panic(fmt.Sprintf("the air conditioner does not conform: %v", err))
	}
	return built
}

func main() {
	local, output := buildAircon()
	app := local
	if url := os.Getenv("AIRCON_URL"); url != "" {
		client, err := httpapi.NewClient(url)
		if err != nil {
			fmt.Fprintf(os.Stderr, "AIRCON_URL: %v\n", err)
			os.Exit(2)
		}
		if sock := os.Getenv("AIRCON_SOCKET"); sock != "" {
			client = client.UnixSocket(sock)
		}
		app = buildForwarded(acidcat.LazyProvider(func() (acidcat.Provider, *acidcat.CallFailure) {
			if _, cf := client.Capabilities(context.Background()); cf != nil {
				return nil, cf
			}
			return client, nil
		}))
	}
	unit := newUnit(true)
	opts := cli.NewCLIOptions("aircon", "0.1.0").
		WithOutput(output).
		WithInterruptGrace(5 * time.Second)
	cli.CLIMain(app, unit, opts)
}
