use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use acid_cat_core::cli::{CliFormats, CliOutput, CliUi, OutputDefault, OutputForm};
use acid_cat_core::{
    App, Application, AttachmentPutInput, Availability, CallFailure, Emitted, Kind,
    MemoryAttachmentStore, Outcome, Provider, RunResult, Skill, Verdict, bytes_stream, fail,
    fail_call, lazy_provider,
};
use serde::Serialize;
use serde_json::json;
use tokio::sync::{broadcast, watch};

#[rustfmt::skip]
mod acidcatgen;
use acidcatgen as catalog;

use catalog::{
    AirconDiagnosticsAttachInput, AirconDiagnosticsAttachOutput, AirconDiagnosticsCaptureOutput,
    AirconFanSetInput, AirconMcpServeInput, AirconModeSetInput, AirconPowerSetInput,
    AirconReadingsListInput, AirconReadingsListInputWhereItem, AirconReadingsListOutput,
    AirconScheduleSetInput, AirconServerRunInput, AirconStatusExportInput,
    AirconStatusRestoreInput, AirconTemperatureSetInput, Alert,
    FailureAttachmentUnavailableOrOffline, FailureOffline, FailureOfflineOrPoweredOff,
    FailureOfflineOrUpToDate, FailureOfflineOrWriteFailed, FanSpeed, Mode, Offline, Reading,
    Schedule, Status,
};

pub struct Unit {
    status: watch::Sender<Status>,
    changes: broadcast::Sender<Status>,
    online: watch::Sender<Availability>,
    firmware: String,
    schedule: Arc<Mutex<Schedule>>,
    files: bool,
    admin_token: Option<String>,
    power_limit: Option<usize>,
    power_changes: Arc<AtomicUsize>,
    role: Option<String>,
}

impl Default for Unit {
    fn default() -> Self {
        Unit {
            status: watch::Sender::new(Status {
                power: false,
                mode: Mode::Cool,
                fan: FanSpeed::Auto,
                target_celsius: 22.0,
                room_celsius: 25.0,
            }),
            changes: broadcast::Sender::new(256),
            online: watch::Sender::new(Availability::Available),
            firmware: "1.0.0".into(),
            schedule: Arc::new(Mutex::new(Schedule {
                days: Vec::new(),
                hours: Vec::new(),
            })),
            files: false,
            admin_token: None,
            power_limit: None,
            power_changes: Arc::new(AtomicUsize::new(0)),
            role: None,
        }
    }
}

impl Unit {
    fn for_request(
        &self,
        admin_token: Option<String>,
        power_limit: Option<usize>,
        role: Option<String>,
    ) -> Self {
        Unit {
            status: self.status.clone(),
            changes: self.changes.clone(),
            online: self.online.clone(),
            firmware: self.firmware.clone(),
            schedule: self.schedule.clone(),
            files: self.files,
            admin_token,
            power_limit,
            power_changes: self.power_changes.clone(),
            role,
        }
    }
}

const OFFLINE: Offline = Offline { since: None };

impl Unit {
    fn is_online(&self) -> bool {
        self.online.borrow().is_available()
    }

    fn change<F>(&self, update: impl FnOnce(&mut Status)) -> RunResult<(), F>
    where
        F: From<Offline>,
    {
        if !self.is_online() {
            return fail(OFFLINE.into());
        }
        let changed = self.status.send_if_modified(|status| {
            let before = status.clone();
            update(status);
            *status != before
        });
        if changed {
            let _ = self.changes.send(self.status.borrow().clone());
        }
        Ok(())
    }

    pub fn set_online(&self, online: bool) {
        self.online.send_replace(if online {
            Availability::Available
        } else {
            Availability::unavailable("The unit is offline.")
        });
    }
}

fn written(
    unit: &Unit,
    path: String,
    status: &impl Serialize,
) -> RunResult<(), FailureOfflineOrWriteFailed> {
    let text = serde_json::to_string(status).unwrap_or_default();
    if !unit.files || std::fs::write(path, text).is_err() {
        return fail(FailureOfflineOrWriteFailed::WriteFailed {});
    }
    Ok(())
}

fn require_admin(purpose: &'static str) -> impl Fn(&Unit) -> Result<(), CallFailure> {
    move |unit| {
        let Some(token) = &unit.admin_token else {
            return Ok(());
        };
        match &unit.role {
            None => Err(CallFailure::new(
                Kind::Unauthenticated,
                format!("Authentication required{purpose}."),
            )),
            Some(role) if role != token => Err(CallFailure::new(
                Kind::Forbidden,
                format!("Admin token required{purpose}."),
            )),
            _ => Ok(()),
        }
    }
}

fn serving(app: App<Unit>) -> App<Unit> {
    use acid_cat_core::capnp;
    use acid_cat_core::http::{HttpAttachments, HttpOptions, HttpSurface};
    use acid_cat_core::mcp::{McpAttachments, McpStdioOptions, serve_stdio};
    use acid_cat_core::remote::{HeaderName, Listen, serve_until_cancelled};
    let skill = concat!(env!("CARGO_MANIFEST_DIR"), "/../mcp-skills/aircon");
    let skill = Skill::read_dir("aircon", skill)
        .unwrap_or_else(|error| panic!("the files of the skill aircon can be read: {error}"));
    let app = catalog::Scopes {
        admin: Arc::new(require_admin("")),
    }
    .apply(app)
    .guard("aircon.power.set", require_admin(" to change power"));
    app.skill(skill)
        .capability(
            catalog::aircon_server_run::<Unit>()
                .finish_after_cancel()
                .run(
                    |AirconServerRunInput { admin, capnp, port }, call| async move {
                        let store = Arc::new(MemoryAttachmentStore::new());
                        let options = HttpOptions {
                            target: "api".into(),
                            base: "/api".into(),
                            attachments: Some(HttpAttachments::new(store.clone())),
                            capnp_bindings: Some(
                                capnp::Bindings::parse(
                                    include_str!("../../acidcatgen/aircon.bindings.json"),
                                    "api",
                                )
                                .expect("valid aircon bindings"),
                            ),
                            ..HttpOptions::default()
                        };
                        let admin_token = admin
                            .as_ref()
                            .map(|a| a.token.clone())
                            .or_else(|| std::env::var("AIRCON_ADMIN_TOKEN").ok());
                        let power_limit = admin
                            .as_ref()
                            .and_then(|a| a.power_limit)
                            .and_then(|v| usize::try_from(v).ok())
                            .or_else(|| {
                                std::env::var("AIRCON_POWER_LIMIT")
                                    .ok()
                                    .and_then(|v| v.parse::<usize>().ok())
                            });
                        let base_unit = call.context_arc();
                        let for_request = move |role| {
                            base_unit.for_request(admin_token.clone(), power_limit, role)
                        };
                        let api = {
                            let for_request = for_request.clone();
                            HttpSurface::with_request_context(
                                call.application(),
                                move |parts| {
                                    let role = parts
                                        .headers
                                        .get("authorization")
                                        .and_then(|v| v.to_str().ok())
                                        .and_then(|v| v.strip_prefix("Bearer "))
                                        .map(str::to_owned);
                                    std::future::ready(Ok(for_request(role)))
                                },
                                options,
                            )
                        }
                        .attachment_owner_from_context(|unit| {
                            (unit.admin_token.is_some() && unit.admin_token == unit.role)
                                .then(|| "admin".to_owned())
                        })
                        .on_response(|parts, status, _ctx, headers| {
                            if let Some(id) = parts.headers.get("x-request-id") {
                                headers.insert(HeaderName::from_static("x-request-id"), id.clone());
                            }
                            if status == acid_cat_core::remote::StatusCode::UNAUTHORIZED {
                                headers.insert(
                                    HeaderName::from_static("www-authenticate"),
                                    acid_cat_core::remote::HeaderValue::from_static(
                                        "Bearer realm=\"aircon\"",
                                    ),
                                );
                            }
                        });
                        let listen = match std::env::var_os("AIRCON_SOCKET") {
                            Some(socket) => Listen::UnixSocket(socket.into()),
                            None => Listen::Address(
                                ([0, 0, 0, 0], u16::try_from(port.unwrap_or(0))?).into(),
                            ),
                        };
                        let routes = vec![("/api".into(), Arc::new(api) as _)];
                        let rpc = if let Some(port) = capnp {
                            let server = capnp::Server::new(
                                call.application(),
                                capnp::ServerOptions {
                                    authenticate: Some(Arc::new(move |auth| {
                                        let role = (!auth.bearer_token.is_empty())
                                            .then_some(auth.bearer_token);
                                        Box::pin(std::future::ready(Ok(Arc::new(for_request(
                                            role,
                                        )))))
                                    })),
                                    attachments: Some(capnp::AttachmentsOptions {
                                        store: Some(store),
                                        ..Default::default()
                                    }),
                                    ..Default::default()
                                },
                            );
                            Some(
                                capnp::serve(
                                    server,
                                    capnp::ServeOptions {
                                        address: format!("127.0.0.1:{port}"),
                                        ..Default::default()
                                    },
                                )
                                .await?,
                            )
                        } else {
                            None
                        };
                        let result =
                            serve_until_cancelled(listen, routes, call.cancel_token(), |url| {
                                eprintln!("{url}/api");
                                if let Some(rpc) = &rpc {
                                    eprintln!("capnp://{}", rpc.address);
                                }
                            })
                            .await;
                        if let Some(rpc) = rpc {
                            rpc.close().await;
                        }
                        result
                    },
                ),
        )
        .capability(
            catalog::aircon_mcp_serve::<Unit>()
                .finish_after_cancel()
                .run(|AirconMcpServeInput { text_only }, call| async move {
                    let options = McpStdioOptions {
                        text_only: text_only.unwrap_or(false),
                        attachments: Some(McpAttachments::new(Arc::new(
                            MemoryAttachmentStore::new(),
                        ))),
                        cancel: call.cancel_token().clone(),
                        ..McpStdioOptions::new("aircon", "0.1.0")
                    };
                    serve_stdio(call.application(), call.context_arc(), options).await;
                    Ok(())
                }),
        )
}

fn word(value: impl Serialize) -> String {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(word)) => word,
        _ => String::new(),
    }
}

fn readings() -> Vec<Reading> {
    const MODES: [Mode; 5] = [Mode::Cool, Mode::Heat, Mode::Dry, Mode::Fan, Mode::Auto];
    const FAN_SPEEDS: [FanSpeed; 4] = [
        FanSpeed::Auto,
        FanSpeed::Low,
        FanSpeed::Medium,
        FanSpeed::High,
    ];
    (0..24)
        .map(|hour: usize| {
            let mut alerts = Vec::new();
            if hour % 6 == 0 {
                alerts.push(Alert::Filter);
            }
            if hour % 4 == 0 {
                alerts.push(Alert::Frost);
            }
            Reading {
                at: format!("2026-01-01T{hour:02}:00:00Z"),
                celsius: 20.0 + (hour % 6) as f64 / 2.0,
                mode: MODES[hour % MODES.len()],
                fan: FAN_SPEEDS[hour % FAN_SPEEDS.len()],
                alerts,
                note: (hour % 8 == 0).then(|| "defrost".into()),
            }
        })
        .collect()
}

fn keeps(filter: &AirconReadingsListInputWhereItem, reading: &Reading) -> bool {
    match filter {
        AirconReadingsListInputWhereItem::Alerts { op, values } => {
            op.keeps_list(values, &reading.alerts)
        }
        AirconReadingsListInputWhereItem::At { op, values } => op.keeps(values, &reading.at),
        AirconReadingsListInputWhereItem::Celsius { op, values } => {
            op.keeps(values, &reading.celsius)
        }
        AirconReadingsListInputWhereItem::Fan { op, values } => op.keeps(values, &reading.fan),
        AirconReadingsListInputWhereItem::Mode { op, values } => op.keeps(values, &reading.mode),
        AirconReadingsListInputWhereItem::Note { op, values } => op.keeps(values, &reading.note),
    }
}

fn report(status: &Status) -> String {
    format!(
        "power: {}\nmode: {}\nfan: {}\ntarget: {}°C\nroom: {}°C\n",
        if status.power { "on" } else { "off" },
        word(status.mode),
        word(status.fan),
        status.target_celsius,
        status.room_celsius
    )
}

fn status_text(status: &Status, ui: &CliUi) -> String {
    format!(
        "{} · {} · fan {} · target {}°C · room {}°C",
        ui.bold(if status.power { "on" } else { "off" }),
        word(status.mode),
        word(status.fan),
        status.target_celsius,
        status.room_celsius
    )
}

fn aircon_app() -> (App<Unit>, CliOutput) {
    let status_get = catalog::aircon_status_get(|unit: &Unit| unit.status.subscribe()).run(
        |(), call| async move {
            let unit = call.context();
            if !unit.is_online() {
                return fail(OFFLINE.into());
            }
            Ok(unit.status.borrow().clone())
        },
    );
    let status_changed = catalog::aircon_status_changed::<Unit>().subscribe(|_, subscription| {
        // A tokio broadcast receiver gets only the values sent after `subscribe`.
        let changes = subscription.context().changes.subscribe();
        futures::stream::unfold(changes, |mut changes| async move {
            let mut skipped = false;
            loop {
                match changes.recv().await {
                    Ok(status) => {
                        let occurrence = Emitted::new(status);
                        let occurrence = if skipped {
                            occurrence.truncated()
                        } else {
                            occurrence
                        };
                        return Some((Ok(occurrence), changes));
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => skipped = true,
                    Err(broadcast::error::RecvError::Closed) => return None,
                }
            }
        })
    });

    let output = CliOutput::new()
        .default_form(OutputDefault::Auto)
        .values(
            ["--output", "-o"],
            [("human", OutputForm::Human), ("json", OutputForm::Json)],
        )
        .switch(["--json"], OutputForm::Json);
    let formats = CliFormats::new()
        .capability(&status_get, status_text)
        .failure_tag("Offline", |Offline { since }: &Offline, ui| {
            let since = since
                .as_ref()
                .map(|since| format!(" since {since}"))
                .unwrap_or_default();
            format!("{}{since}", ui.error("offline"))
        })
        .event(&status_changed, status_text);

    let app = catalog::application()
        .capability(status_get)
        .capability(
            catalog::aircon_status_report::<Unit>().run(|(), call| async move {
                let unit = call.context();
                if !unit.is_online() {
                    return fail(OFFLINE.into());
                }
                Ok(report(&unit.status.borrow()))
            }),
        )
        .capability(catalog::aircon_status_restore::<Unit>().run(
            |AirconStatusRestoreInput { status: restored }, call| async move {
                call.context().change::<FailureOffline>(|status| {
                    *status = Status {
                        room_celsius: status.room_celsius,
                        ..restored
                    }
                })
            },
        ))
        .capability(catalog::aircon_readings_list::<Unit>().run(
            |AirconReadingsListInput {
                 limit,
                 cursor,
                 r#where,
             },
             _| async move {
                let filters = r#where.unwrap_or_default();
                let readings: Vec<Reading> = readings()
                    .into_iter()
                    .filter(|reading| filters.iter().all(|filter| keeps(filter, reading)))
                    .collect();
                let first = cursor.map_or(0, |cursor| cursor.parse().unwrap_or(usize::MAX));
                let limit = usize::try_from(limit.unwrap_or(10)).unwrap_or(0);
                let next = first.saturating_add(limit);
                Ok(AirconReadingsListOutput {
                    items: readings.iter().skip(first).take(limit).cloned().collect(),
                    next_cursor: (next < readings.len()).then(|| next.to_string()),
                })
            },
        ))
        .capability(catalog::aircon_diagnostics_attach::<Unit>().run(
            |AirconDiagnosticsAttachInput { file }, call| async move {
                if !call.context().is_online() {
                    return fail(OFFLINE.into());
                }
                let Some(attachment) = call.attachments().get(&file).await? else {
                    return fail(FailureAttachmentUnavailableOrOffline::AttachmentUnavailable {});
                };
                let meta = attachment.meta.clone();
                let bytes = attachment.read_all().await?;
                Ok(AirconDiagnosticsAttachOutput {
                    name: meta.name,
                    media_type: meta.media_type,
                    size: i64::try_from(bytes.len()).unwrap_or(i64::MAX),
                    sha256: meta.sha256.unwrap_or_default(),
                })
            },
        ))
        .capability(
            catalog::aircon_diagnostics_capture::<Unit>().run(|(), call| async move {
                let unit = call.context();
                if !unit.is_online() {
                    return fail(OFFLINE.into());
                }
                let bytes = report(&unit.status.borrow()).into_bytes();
                let size = bytes.len() as u64;
                let meta = call
                    .attachments()
                    .put(AttachmentPutInput {
                        name: Some("diagnostics.txt".into()),
                        media_type: Some("text/plain".into()),
                        body: bytes_stream(bytes),
                        size: Some(size),
                        max_bytes: None,
                        expected_sha256: None,
                    })
                    .await?;
                Ok(AirconDiagnosticsCaptureOutput { file: meta.handle })
            }),
        )
        .capability(catalog::aircon_power_set::<Unit>().run(
            |AirconPowerSetInput { on }, call| async move {
                let unit = call.context();
                if unit.admin_token.is_some() {
                    if let Some(limit) = unit.power_limit
                        && unit.power_changes.fetch_add(1, Ordering::SeqCst) >= limit
                    {
                        return fail_call(
                            CallFailure::new(
                                Kind::RateLimited,
                                "Power change rate limit exceeded.",
                            )
                            .with_retry_after_seconds(60),
                        );
                    }
                }
                unit.change::<FailureOffline>(|status| status.power = on)
            },
        ))
        .capability(catalog::aircon_mode_set::<Unit>().run(
            |AirconModeSetInput { mode }, call| async move {
                let unit = call.context();
                if !unit.status.borrow().power {
                    return fail(FailureOfflineOrPoweredOff::PoweredOff {});
                }
                unit.change(|status| status.mode = mode)
            },
        ))
        .capability(
            catalog::aircon_temperature_check::<Unit>().check(|input, _| async move {
                let report = catalog::AirconTemperatureCheckOutput {
                    celsius: input.celsius,
                    passed: (16.0..=31.0).contains(&input.celsius),
                };
                Ok(if report.passed {
                    Verdict::Positive(report)
                } else {
                    Verdict::Negative(report)
                })
            }),
        )
        .capability(catalog::aircon_temperature_set::<Unit>().run(
            |AirconTemperatureSetInput { celsius }, call| async move {
                call.context()
                    .change::<FailureOffline>(|status| status.target_celsius = celsius)
            },
        ))
        .capability(catalog::aircon_fan_set::<Unit>().run(
            |AirconFanSetInput { speed }, call| async move {
                call.context()
                    .change::<FailureOffline>(|status| status.fan = speed)
            },
        ))
        .capability(catalog::aircon_schedule_set::<Unit>().run(
            |AirconScheduleSetInput { days, hours }, call| async move {
                let unit = call.context();
                if !unit.is_online() {
                    return fail(OFFLINE.into());
                }
                let schedule = Schedule {
                    days,
                    hours: hours.unwrap_or_else(|| vec![7]),
                };
                *unit
                    .schedule
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = schedule.clone();
                Ok(schedule)
            },
        ))
        .capability(catalog::aircon_status_export::<Unit>().run(
            |AirconStatusExportInput { path }, call| async move {
                let unit = call.context();
                if !unit.is_online() {
                    return fail(OFFLINE.into());
                }
                let status = unit.status.borrow().clone();
                written(unit, path, &status)
            },
        ))
        .capability(
            catalog::aircon_firmware_update()
                .availability(|unit: &Unit| unit.online.subscribe())
                .run(|(), call| async move {
                    fail(FailureOfflineOrUpToDate::UpToDate {
                        version: call.context().firmware.clone(),
                    })
                }),
        )
        .event(status_changed);
    (serving(app), output.formats(formats))
}

pub fn aircon() -> (Arc<Application<Unit>>, CliOutput) {
    let (app, output) = aircon_app();
    let app = app
        .build()
        .unwrap_or_else(|problems| panic!("the air conditioner does not conform: {problems:?}"));
    (app, output)
}

fn forwarded_to(provider: Arc<dyn Provider>) -> Arc<Application<Unit>> {
    let to = provider.clone();
    let app = catalog::application().capability(catalog::aircon_status_export::<Unit>().run(
        move |AirconStatusExportInput { path }, call| {
            let provider = provider.clone();
            async move {
                let id = "aircon.status.get";
                match provider.invoke(id, json!({}), call.cancel_token()).await {
                    Outcome::Value(status) | Outcome::Negative(status) => {
                        written(call.context(), path, &status)
                    }
                    Outcome::Failure(_) => fail(OFFLINE.into()),
                    Outcome::CallFailure(failure) => fail_call(failure),
                }
            }
        },
    ));
    serving(app)
        .forward_rest(catalog::declarations(), move |_| to.clone())
        .build()
        .unwrap_or_else(|problems| panic!("the air conditioner does not conform: {problems:?}"))
}

#[tokio::main]
async fn main() {
    use acid_cat_core::cli::{CliOptions, cli_main};
    use acid_cat_core::http::HttpClient;
    let (local, output) = aircon();
    let app = match std::env::var("AIRCON_URL") {
        Ok(url) => {
            let client = HttpClient::new(&url).unwrap_or_else(|problem| {
                eprintln!("AIRCON_URL: {problem}");
                std::process::exit(2);
            });
            let client = Arc::new(match std::env::var_os("AIRCON_SOCKET") {
                Some(socket) => client.unix_socket(socket),
                None => client,
            });
            forwarded_to(lazy_provider(move || async move {
                client.capabilities().await?;
                Ok::<Arc<dyn Provider>, CallFailure>(client)
            }))
        }
        Err(_) => local,
    };
    let unit = Arc::new(Unit {
        files: true,
        ..Unit::default()
    });
    let options = CliOptions::new("aircon", "0.1.0")
        .output(output)
        .interrupt_grace(std::time::Duration::from_secs(5));
    cli_main(app, unit, options).await
}

#[cfg(test)]
mod tests {
    use acid_cat_core::{Outcome, Session, SubscribeOptions};
    use serde_json::json;
    use tokio_util::sync::CancellationToken;

    use super::*;

    #[test]
    fn the_program_writes_the_catalog_of_the_pkl_module_byte_for_byte() {
        assert_eq!(
            aircon().0.render_catalog(),
            include_str!("../../acidcatgen/aircon.acidcat.json")
        );
    }

    #[tokio::test]
    async fn the_mcp_server_serves_the_skill_aircon_and_passes_the_skill_checks_of_acid_cat_conform()
     {
        use acid_cat_core::mcp::{McpOptions, McpSurface};
        use acid_cat_core::remote::{Routes, serve};
        let unit = Unit::default();
        let mcp = McpSurface::with_request_context(
            aircon().0,
            move |parts| {
                let role = parts
                    .headers
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.strip_prefix("Bearer "))
                    .map(str::to_owned);
                std::future::ready(Ok(unit.for_request(
                    Some("admin-secret".into()),
                    None,
                    role,
                )))
            },
            McpOptions::new("aircon", "0.1.0"),
        );
        let routes: Routes = vec![("/mcp".into(), Arc::new(mcp) as _)];
        let served = serve(([127, 0, 0, 1], 0).into(), routes)
            .await
            .expect("the server starts");
        let url = format!("{}/mcp", served.url());
        let output = tokio::task::spawn_blocking(move || {
            std::process::Command::new("node")
                .args(["test-support/check-mcp-skills.ts", &url])
                .arg(include_str!("../../acidcatgen/aircon.acidcat.json"))
                .args(["mcp", "aircon"])
                .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.."))
                .output()
                .expect("node runs")
        })
        .await
        .expect("the checks run");
        served.close().await;
        let checks: Vec<serde_json::Value> =
            serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
                panic!(
                    "checkMcpSkills writes no JSON ({error}):\n{}",
                    String::from_utf8_lossy(&output.stderr)
                )
            });
        let failed: Vec<_> = checks
            .iter()
            .filter(|check| check["passed"] != true)
            .collect();
        assert!(failed.is_empty(), "{failed:#?}");
        assert!(
            checks.iter().any(|check| check["name"]
                .as_str()
                .is_some_and(|name| name.starts_with("the size and the digest"))),
            "{checks:#?}"
        );
    }

    #[tokio::test]
    async fn the_unit_works_through_a_session() {
        let unit = Arc::new(Unit::default());
        let session = Session::open(&aircon().0, "mcp", unit.clone());
        let cancel = CancellationToken::new();
        assert_eq!(
            session
                .invoke("aircon.mode.set", json!({ "mode": "heat" }), &cancel)
                .await,
            Outcome::Failure(json!({ "_tag": "PoweredOff" }))
        );
        assert_eq!(
            session
                .invoke("aircon.power.set", json!({ "on": true }), &cancel)
                .await,
            Outcome::Value(json!(null))
        );
        let Outcome::CallFailure(invalid) = session
            .invoke("aircon.temperature.set", json!({ "celsius": 40 }), &cancel)
            .await
        else {
            panic!("a temperature outside 16 to 31 is a call failure");
        };
        assert_eq!(invalid.kind, acid_cat_core::Kind::InvalidInput);
        assert_eq!(
            session
                .invoke("aircon.schedule.set", json!({ "days": ["sat"] }), &cancel)
                .await,
            Outcome::Value(json!({ "days": ["sat"], "hours": [7] })),
            "the default hour is 7"
        );
        for input in [
            json!({ "days": ["noon"] }),
            json!({ "days": ["mon"], "hours": [24] }),
        ] {
            let outcome = session
                .invoke("aircon.schedule.set", input.clone(), &cancel)
                .await;
            assert!(
                matches!(&outcome, Outcome::CallFailure(failure) if failure.kind == acid_cat_core::Kind::InvalidInput),
                "{input}: {outcome:?}"
            );
        }
        unit.set_online(false);
        assert_eq!(
            session
                .invoke("aircon.fan.set", json!({ "speed": "high" }), &cancel)
                .await,
            Outcome::Failure(json!({ "_tag": "Offline" }))
        );
    }

    #[tokio::test]
    async fn aircon_status_changed_gives_the_new_status_after_each_change_and_nothing_for_the_same_status()
     {
        let unit = Arc::new(Unit::default());
        let session = Session::open(&aircon().0, "app", unit.clone());
        let cancel = CancellationToken::new();
        let mut occurrences = session
            .subscribe(
                "aircon.status.changed",
                json!({}),
                SubscribeOptions::default(),
            )
            .expect("the subscription starts");
        session
            .invoke("aircon.power.set", json!({ "on": true }), &cancel)
            .await;
        session
            .invoke("aircon.power.set", json!({ "on": true }), &cancel)
            .await;
        session
            .invoke("aircon.fan.set", json!({ "speed": "high" }), &cancel)
            .await;
        let power = occurrences
            .next()
            .await
            .expect("an occurrence")
            .expect("no call failure");
        assert_eq!(power.name, "aircon.status.changed");
        assert_eq!(
            power.data,
            json!({ "power": true, "mode": "cool", "fan": "auto", "targetCelsius": 22.0, "roomCelsius": 25.0 })
        );
        let fan = occurrences
            .next()
            .await
            .expect("an occurrence")
            .expect("no call failure");
        assert_eq!(fan.data["fan"], json!("high"));
        assert_eq!(fan.data["power"], json!(true));
        assert_eq!(unit.changes.receiver_count(), 1);
        drop(occurrences);
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while unit.changes.receiver_count() > 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the subscription stops listening when it ends");
    }

    #[tokio::test]
    async fn the_state_of_aircon_status_get_gives_the_current_value_and_each_change() {
        let unit = Arc::new(Unit::default());
        let session = Session::open(&aircon().0, "app", unit.clone());
        let mut state = session
            .state("aircon.status.get")
            .expect("aircon.status.get has state");
        assert_eq!(state.snapshot()["power"], json!(false));
        session
            .invoke(
                "aircon.power.set",
                json!({ "on": true }),
                &CancellationToken::new(),
            )
            .await;
        assert!(state.changed().await);
        assert_eq!(state.snapshot()["power"], json!(true));
        assert!(session.state("aircon.power.set").is_none());
    }

    fn human_text(name: &str) -> String {
        let declaration = format!("export const {name} = \"");
        include_str!("../../test/human.ts")
            .lines()
            .find_map(|line| line.strip_prefix(&declaration)?.strip_suffix("\";"))
            .unwrap_or_else(|| panic!("test/human.ts has the string {name}"))
            .to_owned()
    }

    async fn cli(unit: Arc<Unit>, args: &[&str], on_terminal: bool) -> (i32, String) {
        use acid_cat_core::cli::{CliIo, CliOptions, run_cli};

        let (app, output) = aircon();
        let written = Arc::new(Mutex::new(String::new()));
        let (stdout, document) = (written.clone(), written.clone());
        let mut io = CliIo {
            stdout: Box::new(move |text| stdout.lock().unwrap().push_str(text)),
            stderr: Box::new(|text| panic!("no text on standard error: {text}")),
            write: Box::new(move |text| document.lock().unwrap().push_str(text)),
            stdin: Box::new(|| Ok(Vec::new())),
            cancel: CancellationToken::new(),
        };
        let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
        let mut options = CliOptions::new("aircon", "0.1.0").output(output);
        if on_terminal {
            options.auto_form = Some(OutputForm::Human);
        }
        let code = run_cli(&app, unit, &options, &args, &mut io)
            .await
            .expect("the command line starts");
        let text = written.lock().unwrap().clone();
        (code, text)
    }

    async fn on_terminal(unit: Arc<Unit>, args: &[&str]) -> (i32, String) {
        cli(unit, args, true).await
    }

    #[tokio::test]
    async fn each_alias_of_the_command_line_calls_its_capability_with_its_fixed_input() {
        let unit = Arc::new(Unit::default());
        let call = |args: &'static [&'static str]| cli(unit.clone(), args, false);
        let status = |text: String| -> serde_json::Value {
            serde_json::from_str(&text).expect("the output is JSON")
        };
        assert_eq!(call(&["--on"]).await.0, 0);
        assert!(unit.status.borrow().power);
        assert_eq!(status(call(&["status"]).await.1)["power"], json!(true));
        assert_eq!(call(&["--off"]).await.0, 0);
        assert!(!unit.status.borrow().power);
        assert_eq!(
            status(call(&[]).await.1)["power"],
            json!(false),
            "the default alias is status"
        );
        let (code, report) = call(&["export", "report"]).await;
        assert_eq!(code, 0);
        assert!(!report.is_empty());
        assert_eq!(call(&["fan", "high"]).await.0, 0);
        assert_eq!(unit.status.borrow().fan, FanSpeed::High);
        assert_eq!(call(&["fan", "auto"]).await.0, 0);
        assert_eq!(unit.status.borrow().fan, FanSpeed::Auto);
        assert_eq!(call(&["fan", "--speed", "low"]).await.0, 0);
        assert_eq!(unit.status.borrow().fan, FanSpeed::Low);
        assert_eq!(call(&["aircon", "power", "--on"]).await.0, 0);
        assert!(unit.status.borrow().power);
    }

    #[tokio::test]
    async fn on_a_terminal_the_command_line_writes_the_human_form_unless_an_output_flag_chooses_json()
     {
        let unit = || Arc::new(Unit::default());
        assert_eq!(
            on_terminal(unit(), &["status"]).await,
            (0, human_text("STATUS_OFF"))
        );
        let (code, json) = on_terminal(unit(), &["status", "--json"]).await;
        assert_eq!(code, 0);
        let status: serde_json::Value = serde_json::from_str(&json).expect("the output is JSON");
        assert_eq!(status["power"], serde_json::json!(false));
        assert_eq!(on_terminal(unit(), &["--json"]).await, (0, json));
        let offline = unit();
        offline.set_online(false);
        assert_eq!(
            on_terminal(offline, &["aircon", "status", "get"]).await,
            (1, human_text("OFFLINE"))
        );
    }

    #[tokio::test]
    async fn aircon_firmware_update_is_unavailable_while_the_unit_is_offline() {
        let unit = Arc::new(Unit::default());
        let session = Session::open(&aircon().0, "app", unit.clone());
        let cancel = CancellationToken::new();
        assert_eq!(
            session
                .invoke("aircon.firmware.update", json!({}), &cancel)
                .await,
            Outcome::Failure(json!({ "_tag": "UpToDate", "version": "1.0.0" }))
        );
        unit.set_online(false);
        let Outcome::CallFailure(failure) = session
            .invoke("aircon.firmware.update", json!({}), &cancel)
            .await
        else {
            panic!("a call failure")
        };
        assert_eq!(failure.kind, acid_cat_core::Kind::Unavailable);
    }

    #[tokio::test]
    async fn aircon_serves_api_over_capnp_with_state_and_status_changed_events() {
        use acid_cat_core::capnp::{DialOptions, ServeOptions, Server, ServerOptions, dial, serve};
        let bindings = acid_cat_core::capnp::Bindings::parse(
            include_str!("../../acidcatgen/aircon.bindings.json"),
            "api",
        )
        .expect("generated bindings");
        for (bindings, denied, zstd, zstd_stream) in [
            (None, false, false, false),
            (Some(bindings.clone()), false, false, false),
            (Some(bindings.clone()), false, true, false),
            (Some(bindings.clone()), false, false, true),
            (Some(bindings), true, false, false),
        ] {
            let unit = Unit::default();
            let resolutions = Arc::new(AtomicUsize::new(0));
            let reached = Arc::new(AtomicUsize::new(0));
            let count = resolutions.clone();
            let probe = {
                let calls = reached.clone();
                move |_: &Unit| {
                    calls.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                }
            };
            let app = aircon_app()
                .0
                .scope("admin", move |unit| {
                    count.fetch_add(1, Ordering::SeqCst);
                    require_admin("")(unit)
                })
                .guard("aircon.schedule.set", probe.clone())
                .guard("aircon.status.changed", probe)
                .build()
                .expect("valid application");
            let srv = Server::new(
                app,
                ServerOptions {
                    target: "api".to_string(),
                    bindings: bindings.clone(),
                    authenticate: Some(Arc::new(move |auth| {
                        let role = (!auth.bearer_token.is_empty()).then_some(auth.bearer_token);
                        Box::pin(std::future::ready(Ok(Arc::new(unit.for_request(
                            Some("admin".into()),
                            None,
                            role,
                        )))))
                    })),
                    ..Default::default()
                },
            );
            let served = serve(
                srv,
                ServeOptions {
                    zstd,
                    zstd_stream,
                    ..Default::default()
                },
            )
            .await
            .expect("serve capnp");
            let client = dial(DialOptions {
                address: Some(served.address.clone()),
                bindings,
                zstd,
                zstd_stream,
                bearer_token: if denied { "" } else { "admin" }.into(),
                ..Default::default()
            })
            .await
            .expect("dial capnp");
            let cancel = CancellationToken::new();

            assert_eq!(resolutions.load(Ordering::SeqCst), 0);
            if denied {
                let outcome = client
                    .invoke("aircon.schedule.set", json!({"days":[]}), &cancel)
                    .await;
                assert!(
                    matches!(outcome, Outcome::CallFailure(f) if f.kind==Kind::Unauthenticated)
                );
                let sub = client
                    .subscribe(
                        "aircon.status.changed",
                        json!({}),
                        SubscribeOptions::default(),
                    )
                    .await;
                assert!(matches!(sub,Err(f) if f.kind==Kind::Unauthenticated));
                assert_eq!(resolutions.load(Ordering::SeqCst), 1);
                assert_eq!(reached.load(Ordering::SeqCst), 0);
                client.close().await;
                served.close().await;
                continue;
            }
            let check = client
                .invoke(
                    "aircon.temperature.check",
                    json!({"celsius": 35.5}),
                    &cancel,
                )
                .await;
            assert_eq!(
                check,
                Outcome::Negative(json!({"celsius": 35.5, "passed": false}))
            );
            let initial = client.invoke("aircon.status.get", json!({}), &cancel).await;
            assert!(matches!(initial, Outcome::Value(ref v) if v["power"] == false));

            let mut sub = client
                .subscribe(
                    "aircon.status.changed",
                    json!({}),
                    SubscribeOptions::default(),
                )
                .await
                .expect("subscribe");
            let set_out = client
                .invoke("aircon.power.set", json!({ "on": true }), &cancel)
                .await;
            assert_eq!(set_out, Outcome::Value(serde_json::Value::Null));

            let occ = sub.next().await.expect("occ").expect("ok");
            assert_eq!(occ.data["power"], true);
            sub.cancel();

            let state = client
                .state_value("aircon.status.get")
                .await
                .expect("state");
            assert_eq!(state["power"], true);

            client.close().await;
            served.close().await;
        }
    }

    #[tokio::test]
    async fn aircon_single_port_tls_alpn_serves_http2_and_capnp() {
        use acid_cat_core::capnp::{
            Bindings, DialOptions, MuxOptions, Server, ServerOptions, dial, serve_tls_alpn,
            tls_client_config_tls13, tls_server_config_tls13,
        };
        use acid_cat_core::http::{HttpClient, HttpOptions, HttpSurface};

        let dir = std::env::temp_dir().join(format!(
            "aircon-rust-alpn-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let ca_key = dir.join("ca.key");
        let ca_cert = dir.join("ca.pem");
        let key_path = dir.join("key.pem");
        let csr_path = dir.join("leaf.csr");
        let cert_path = dir.join("cert.pem");
        let ext_path = dir.join("ext.cnf");
        std::fs::write(
            &ext_path,
            "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n",
        )
        .expect("ext");
        let run = |args: &[&str]| {
            let status = std::process::Command::new("openssl")
                .args(args)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .expect("openssl");
            assert!(status.success(), "openssl failed: {args:?}");
        };
        run(&[
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:prime256v1",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=Aircon Test CA",
            "-addext",
            "basicConstraints=critical,CA:TRUE",
            "-addext",
            "keyUsage=critical,keyCertSign,cRLSign",
            "-keyout",
            ca_key.to_str().unwrap(),
            "-out",
            ca_cert.to_str().unwrap(),
        ]);
        run(&[
            "req",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:prime256v1",
            "-nodes",
            "-subj",
            "/CN=localhost",
            "-keyout",
            key_path.to_str().unwrap(),
            "-out",
            csr_path.to_str().unwrap(),
        ]);
        run(&[
            "x509",
            "-req",
            "-in",
            csr_path.to_str().unwrap(),
            "-CA",
            ca_cert.to_str().unwrap(),
            "-CAkey",
            ca_key.to_str().unwrap(),
            "-CAcreateserial",
            "-days",
            "1",
            "-extfile",
            ext_path.to_str().unwrap(),
            "-out",
            cert_path.to_str().unwrap(),
        ]);
        let ca_pem = std::fs::read_to_string(&ca_cert).expect("ca");
        let cert_pem = std::fs::read_to_string(&cert_path).expect("cert");
        let key_pem = std::fs::read_to_string(&key_path).expect("key");
        let _ = std::fs::remove_dir_all(&dir);

        let (app, _) = aircon();
        let unit = Arc::new(Unit::default());
        let bindings =
            Bindings::parse(include_str!("../../acidcatgen/aircon.bindings.json"), "api")
                .expect("bindings");
        let http_surface = Arc::new(HttpSurface::new(
            app.clone(),
            unit.clone(),
            HttpOptions {
                target: "api".into(),
                base: "/api".into(),
                ..Default::default()
            },
        ));
        let capnp_srv = Server::new(
            app,
            ServerOptions {
                target: "api".into(),
                bindings: Some(bindings.clone()),
                context: Some(unit),
                ..Default::default()
            },
        );
        let server_tls = tls_server_config_tls13(&cert_pem, &key_pem).expect("server tls");
        let client_tls = tls_client_config_tls13(&[ca_pem.as_bytes()]).expect("client tls");
        let served = serve_tls_alpn(
            capnp_srv,
            vec![("/api".into(), http_surface)],
            MuxOptions::new("127.0.0.1:0", server_tls),
        )
        .await
        .expect("serve_tls_alpn");
        let url = served.url.clone().expect("https url");

        let client = dial(DialOptions {
            address: Some(served.address.clone()),
            tls: Some(client_tls),
            tls_server_name: Some("localhost".into()),
            bindings: Some(bindings),
            ..Default::default()
        })
        .await
        .expect("dial");
        let cancel = CancellationToken::new();
        assert_eq!(
            client
                .invoke("aircon.power.set", json!({ "on": true }), &cancel)
                .await,
            Outcome::Value(serde_json::Value::Null)
        );

        let http_client = HttpClient::new(&format!("{url}/api"))
            .expect("http client")
            .trust_certificate(&ca_pem);
        let status_out = http_client.invoke("aircon.status.get", &json!({})).await;
        assert!(matches!(status_out, Outcome::Value(ref v) if v["power"] == true));

        client.close().await;
        served.close().await;
    }
}
