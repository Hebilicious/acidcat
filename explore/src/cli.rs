use std::collections::HashSet;
use std::ops::ControlFlow;
use std::process::Command;
use std::sync::{Arc, Mutex};

use acid_cat_core::cli::{CliIo, CliOptions, run_cli};
use ephyra::{BoxGen, GenExt, Source};
use serde_json::Value;
use tokio::runtime::Runtime;
use tokio_util::sync::CancellationToken;

use crate::workers::{
    JsonLineWorker, core_blood_fixture_binary, core_go_fixture_binary, spawn_effect_cli_worker,
    spawn_node_worker,
};
use crate::{fixture::Fixture, fixture_app};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FlagArg {
    pub name: String,
    pub value: Option<String>,
    pub equals_form: bool,
}

impl FlagArg {
    fn val(name: &str, value: String, equals_form: bool) -> Self {
        FlagArg {
            name: name.into(),
            value: Some(value),
            equals_form,
        }
    }

    fn bare(name: &str) -> Self {
        FlagArg {
            name: name.into(),
            value: None,
            equals_form: false,
        }
    }

    pub fn push_args(&self, out: &mut Vec<String>) {
        match &self.value {
            Some(value) if self.equals_form => out.push(format!("{}={value}", self.name)),
            Some(value) => {
                out.push(self.name.clone());
                out.push(value.clone());
            }
            None => out.push(self.name.clone()),
        }
    }

    pub fn size(&self) -> u64 {
        1 + self.name.len() as u64
            + self.value.as_ref().map_or(0, |v| 1 + v.len() as u64)
            + u64::from(self.equals_form)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CliCommand {
    List {
        help: bool,
    },
    DefaultAlias {
        flags: Vec<FlagArg>,
        help: bool,
    },
    Capability {
        path: Vec<String>,
        flags: Vec<FlagArg>,
        separator: bool,
        trailing: Vec<String>,
        help: bool,
    },
    Alias {
        words: Vec<String>,
        positionals: Vec<String>,
        flags: Vec<FlagArg>,
        separator: bool,
        help: bool,
    },
    GenericCall {
        id: String,
        json_arg: Option<String>,
    },
    GenericWatch {
        id: String,
        json_arg: Option<String>,
        flags: Vec<FlagArg>,
    },
}

fn strs(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

impl CliCommand {
    fn cap(path: &[&str], flags: Vec<FlagArg>, help: bool) -> Self {
        CliCommand::Capability {
            path: strs(path),
            flags,
            separator: false,
            trailing: vec![],
            help,
        }
    }

    fn alias(
        words: &[&str],
        positionals: Vec<String>,
        flags: Vec<FlagArg>,
        separator: bool,
        help: bool,
    ) -> Self {
        CliCommand::Alias {
            words: strs(words),
            positionals,
            flags,
            separator,
            help,
        }
    }

    pub fn to_args(&self) -> Vec<String> {
        let mut out = Vec::new();
        match self {
            CliCommand::List { help } => {
                out.push("listCatalog".into());
                if *help {
                    out.push("--help".into());
                }
            }
            CliCommand::DefaultAlias { flags, help } => {
                flags.iter().for_each(|f| f.push_args(&mut out));
                if *help {
                    out.push("--help".into());
                }
            }
            CliCommand::Capability {
                path: head,
                flags,
                separator,
                trailing: tail,
                help,
            }
            | CliCommand::Alias {
                words: head,
                positionals: tail,
                flags,
                separator,
                help,
            } => {
                if *separator {
                    out.push("--".into());
                }
                out.extend(head.iter().cloned());
                flags.iter().for_each(|f| f.push_args(&mut out));
                if *help {
                    out.push("--help".into());
                }
                out.extend(tail.iter().cloned());
            }
            CliCommand::GenericCall { id, json_arg } => {
                out.push("callCapability".into());
                out.push(id.clone());
                if let Some(arg) = json_arg {
                    out.push(arg.clone());
                }
            }
            CliCommand::GenericWatch {
                id,
                json_arg,
                flags,
            } => {
                out.push("watchEvent".into());
                out.push(id.clone());
                if let Some(arg) = json_arg {
                    out.push(arg.clone());
                }
                flags.iter().for_each(|f| f.push_args(&mut out));
            }
        }
        out
    }

    pub fn is_event_invocation(&self) -> bool {
        match self {
            CliCommand::GenericWatch { .. } => true,
            CliCommand::Alias { words, .. } => matches!(
                words.first().map(String::as_str),
                Some("ticks" | "ticks-to" | "broken-ticks" | "echoes")
            ),
            _ => false,
        }
    }

    pub fn is_document_invocation(&self) -> bool {
        match self {
            CliCommand::Capability { path, .. } => {
                path.len() == 2 && path[0] == "fixture" && path[1] == "document"
            }
            CliCommand::Alias { words, .. } => words.len() == 1 && words[0] == "page",
            CliCommand::GenericCall { id, .. } => id == "fixture.document",
            _ => false,
        }
    }

    pub fn is_help_invocation(&self) -> bool {
        self.to_args().iter().any(|a| a == "--help" || a == "-h")
    }

    pub fn is_check_invocation(&self) -> bool {
        match self {
            CliCommand::Capability { path, .. } => {
                path.len() == 2 && path[0] == "fixture" && path[1] == "check"
            }
            CliCommand::Alias { words, .. } => words.len() == 1 && words[0] == "check",
            CliCommand::GenericCall { id, .. } => id == "fixture.check",
            _ => false,
        }
    }
}

pub fn cli_size(cmd: &CliCommand) -> u64 {
    let flags_size = |flags: &[FlagArg]| -> u64 { flags.iter().map(|f| 1 + f.size()).sum() };
    let strings_size = |items: &[String]| -> u64 { items.iter().map(|s| 1 + s.len() as u64).sum() };
    match cmd {
        CliCommand::List { help } => u64::from(*help),
        CliCommand::DefaultAlias { flags, help } => 10 + flags_size(flags) + u64::from(*help),
        CliCommand::Capability {
            path,
            flags,
            separator,
            trailing,
            help,
        } => {
            20 + strings_size(path)
                + flags_size(flags)
                + u64::from(*separator)
                + strings_size(trailing)
                + u64::from(*help)
        }
        CliCommand::Alias {
            words,
            positionals,
            flags,
            separator,
            help,
        } => {
            30 + strings_size(words)
                + strings_size(positionals)
                + flags_size(flags)
                + u64::from(*separator)
                + u64::from(*help)
        }
        CliCommand::GenericCall { id, json_arg } => {
            40 + id.len() as u64 + json_arg.as_ref().map_or(0, |s| 1 + s.len() as u64)
        }
        CliCommand::GenericWatch {
            id,
            json_arg,
            flags,
        } => {
            50 + id.len() as u64
                + json_arg.as_ref().map_or(0, |s| 1 + s.len() as u64)
                + flags_size(flags)
        }
    }
}

fn has_valid_flags(flags: &[FlagArg]) -> bool {
    if flags.len() > 5 {
        return false;
    }
    let mut seen = HashSet::new();
    for flag in flags {
        if !flag.name.starts_with('-') {
            return false;
        }
        let repeatable = matches!(
            flag.name.as_str(),
            "--steps" | "--tags" | "--where" | "--items" | "--webhook-tags"
        );
        let key = flag
            .name
            .strip_prefix("--no-")
            .unwrap_or_else(|| flag.name.strip_prefix("--").unwrap_or(&flag.name));
        if !repeatable && !seen.insert(key) {
            return false;
        }
    }
    true
}

pub fn is_valid_cli_command(cmd: &CliCommand) -> bool {
    match cmd {
        CliCommand::List { .. } => true,
        CliCommand::DefaultAlias { flags, .. } => has_valid_flags(flags),
        CliCommand::Capability {
            path,
            flags,
            trailing,
            ..
        } => {
            !path.is_empty()
                && path.len() <= 3
                && path.iter().all(|s| !s.is_empty())
                && has_valid_flags(flags)
                && trailing.len() <= 3
                && !(path.len() >= 2
                    && path[0] == "fixture"
                    && path[1] == "hold"
                    && flags.iter().any(|f| f.name == "--key"))
        }
        CliCommand::Alias {
            words,
            positionals,
            flags,
            ..
        } => {
            !words.is_empty()
                && words.len() <= 2
                && words.iter().all(|s| !s.is_empty())
                && positionals.len() <= 4
                && has_valid_flags(flags)
        }
        CliCommand::GenericCall { id, json_arg } => {
            !id.is_empty()
                && !(id == "fixture.hold"
                    && json_arg
                        .as_deref()
                        .is_some_and(|j| j.contains("\"key\":\"")))
        }
        CliCommand::GenericWatch { id, flags, .. } => {
            !id.is_empty() && id != "fixture.watch" && has_valid_flags(flags)
        }
    }
}

const SAMPLE_STRINGS: &[&str] = &[
    "hello",
    "world",
    "",
    "a-b",
    "42",
    "true",
    "-x",
    "line1\nline2",
    "café",
];

const SAMPLE_FILTERS: &[&str] = &[
    "parity=even",
    "parity=odd",
    "parity!=even",
    "note=four",
    "note=null",
    "note!=null",
    "note=four,null",
    "tags=three,five",
    "tags!=five",
    "n=2,4,6",
    "n!=1,3",
    "n=bad",
    "unknown=1",
    "parity=",
    "badfilter",
];

fn pick(g: &mut Source, choices: &[&str]) -> String {
    choices[g.index(choices.len())].to_owned()
}

fn push_flag(
    g: &mut Source,
    flags: &mut Vec<FlagArg>,
    prob: f64,
    name: &str,
    choices: &[&str],
    eq_prob: f64,
) {
    if g.bool_with(prob) {
        flags.push(FlagArg::val(name, pick(g, choices), g.bool_with(eq_prob)));
    }
}

fn maybe_single_flag(
    g: &mut Source,
    prob: f64,
    name: &str,
    choices: &[&str],
    eq_prob: f64,
) -> Vec<FlagArg> {
    let mut flags = Vec::new();
    push_flag(g, &mut flags, prob, name, choices, eq_prob);
    flags
}

fn gen_flags_for_flags_cap(g: &mut Source, include_mode: bool) -> Vec<FlagArg> {
    let mut flags = Vec::new();
    let mut used = HashSet::new();
    if include_mode && g.bool_with(0.85) {
        used.insert("mode");
        flags.push(FlagArg::val(
            "--mode",
            pick(g, &["fast", "slow", "invalid"]),
            g.bool_with(0.3),
        ));
    }
    let extra_count = g.int(0usize..=3);
    for _ in 0..extra_count {
        if flags.len() >= 5 {
            break;
        }
        let flag = match g.int(0u8..=7) {
            0 if used.insert("count") => FlagArg::val(
                "--count",
                pick(g, &["0", "1", "-5", "42", "2.0", "2.5", "abc"]),
                g.bool_with(0.3),
            ),
            1 if used.insert("ratio") => FlagArg::val(
                "--ratio",
                pick(g, &["0", "0.5", "-1.25", "10", "nan", "abc"]),
                g.bool_with(0.3),
            ),
            2 if used.insert("label") => {
                FlagArg::val("--label", pick(g, SAMPLE_STRINGS), g.bool_with(0.3))
            }
            3 if used.insert("verbose") => FlagArg::bare("--verbose"),
            4 if used.insert("extra") => FlagArg::val(
                "--extra",
                pick(
                    g,
                    &["{}", "{\"a\":1}", "{\"nested\":{\"b\":true}}", "[]", "{bad"],
                ),
                g.bool_with(0.3),
            ),
            5 => FlagArg::val(
                "--steps",
                pick(g, &["1", "2", "-3", "[]", "[1,2]", "nope"]),
                g.bool_with(0.3),
            ),
            6 => FlagArg::val(
                "--tags",
                pick(g, &["alpha", "beta", "[]", "[\"x\",\"y\"]"]),
                g.bool_with(0.3),
            ),
            7 if used.insert("unknown-flag") => FlagArg {
                name: "--unknown-flag".into(),
                value: if g.bool() { Some("x".into()) } else { None },
                equals_form: g.bool_with(0.3),
            },
            _ => continue,
        };
        flags.push(flag);
    }
    flags
}

const CHECK_PATHS: &[&str] = &["good", "bad", "warning", "ordinary", "invalid", ""];

fn gen_check_flags(g: &mut Source, include_path: bool) -> Vec<FlagArg> {
    let mut flags = Vec::new();
    if include_path {
        push_flag(g, &mut flags, 0.9, "--path", CHECK_PATHS, 0.3);
    }
    if g.bool_with(0.45) {
        flags.push(FlagArg::bare("--strict"));
    }
    if g.bool_with(0.35) {
        if g.bool_with(0.5) {
            flags.push(FlagArg::val(
                "--view",
                pick(g, &["line", "missing"]),
                g.bool_with(0.3),
            ));
        } else {
            flags.push(FlagArg::bare("--json"));
        }
    }
    flags
}

fn gen_flagsets_flags(g: &mut Source, include_endpoint: bool) -> Vec<FlagArg> {
    let specs: &[(f64, &str, &[&str])] = &[
        (
            if include_endpoint { 0.75 } else { 0.2 },
            "--endpoint",
            &["tcp://a", "tcp://b", ""],
        ),
        (
            if include_endpoint { 0.35 } else { 0.2 },
            "--label",
            SAMPLE_STRINGS,
        ),
        (
            if include_endpoint { 0.4 } else { 0.2 },
            "--endpoint-mode",
            &["direct", "gate", "bad"],
        ),
        (0.45, "--webhook-cert", &["c.pem", ""]),
        (0.45, "--webhook-key", &["k.pem", ""]),
        (0.3, "--webhook-min-ttl-ms", &["1000", "0", "bad"]),
        (0.3, "--webhook-tags", &["alpha", "beta", "[\"x\",\"y\"]"]),
        (0.15, "--webhook", &["{\"cert\":\"c\",\"key\":\"k\"}"]),
    ];
    let mut flags = Vec::new();
    for &(prob, name, choices) in specs {
        if flags.len() < 5 {
            push_flag(g, &mut flags, prob, name, choices, 0.3);
        }
    }
    flags
}

fn generate_capability_command(g: &mut Source) -> CliCommand {
    match g.int(0u8..=18) {
        0 => CliCommand::cap(
            &["fixture", "echo"],
            maybe_single_flag(g, 0.85, "--text", SAMPLE_STRINGS, 0.35),
            g.bool_with(0.1),
        ),
        1 => CliCommand::cap(&["fixture", "refuse"], vec![], g.bool_with(0.1)),
        2 => CliCommand::cap(&["fixture", "crash"], vec![], g.bool_with(0.1)),
        3 => CliCommand::cap(
            &["fixture", "flags"],
            gen_flags_for_flags_cap(g, true),
            g.bool_with(0.08),
        ),
        4 => {
            let mut flags = maybe_single_flag(g, 0.85, "--text", SAMPLE_STRINGS, 0.3);
            if g.bool_with(0.5) {
                flags.push(FlagArg::bare("--loud"));
            }
            CliCommand::cap(&["fixture", "note"], flags, g.bool_with(0.1))
        }
        5 => CliCommand::cap(
            &["fixture", "document"],
            maybe_single_flag(g, 0.85, "--text", SAMPLE_STRINGS, 0.3),
            g.bool_with(0.1),
        ),
        6 => {
            let mut flags = maybe_single_flag(g, 0.85, "--text", SAMPLE_STRINGS, 0.3);
            push_flag(
                g,
                &mut flags,
                0.5,
                "--data",
                &["{}", "{\"k\":1}", "{bad"],
                0.3,
            );
            CliCommand::cap(&["fixture", "read"], flags, g.bool_with(0.1))
        }
        7 => {
            let mut flags = Vec::new();
            push_flag(
                g,
                &mut flags,
                0.85,
                "--count",
                &["0", "5", "15", "25", "-1", "200", "2.5"],
                0.3,
            );
            push_flag(
                g,
                &mut flags,
                0.45,
                "--limit",
                &["1", "3", "10", "0", "11", "abc"],
                0.3,
            );
            push_flag(
                g,
                &mut flags,
                0.35,
                "--cursor",
                &["0", "3", "10", "bad"],
                0.3,
            );
            push_flag(g, &mut flags, 0.6, "--where", SAMPLE_FILTERS, 0.3);
            CliCommand::cap(&["fixture", "pages"], flags, g.bool_with(0.1))
        }
        8 => {
            let n = g.int(0usize..=3);
            let flags = (0..n)
                .map(|_| {
                    FlagArg::val(
                        "--items",
                        pick(g, &["one", "two", "[]", "[\"a\",\"b\"]"]),
                        g.bool_with(0.3),
                    )
                })
                .collect();
            CliCommand::cap(&["fixture", "repeat"], flags, false)
        }
        9 => CliCommand::cap(&["fixture", "held"], vec![], false),
        10 => CliCommand::cap(&["fixture", "toggle"], vec![], false),
        11 => CliCommand::cap(
            &["fixture", "switch", "set"],
            if g.bool_with(0.8) {
                vec![FlagArg::bare("--on")]
            } else {
                vec![]
            },
            false,
        ),
        12 => CliCommand::cap(
            &["fixture", "release"],
            maybe_single_flag(g, 0.8, "--key", &["k1", "k2", ""], 0.3),
            false,
        ),
        13 => CliCommand::cap(&["fixture", "starts"], vec![], false),
        14 => CliCommand::cap(&["fixture", "hold"], vec![], false),
        15 => {
            let mut flags = maybe_single_flag(
                g,
                0.9,
                "--kind",
                &["unauthenticated", "forbidden", "rate-limited", "invalid"],
                0.3,
            );
            let retry_flag = pick(
                g,
                &[
                    "--retry-after-seconds",
                    "--retryAfterSeconds",
                    "--retry_after_seconds",
                ],
            );
            push_flag(
                g,
                &mut flags,
                0.45,
                &retry_flag,
                &["0", "42", "-1", "abc"],
                0.3,
            );
            CliCommand::cap(&["fixture", "guard"], flags, g.bool_with(0.1))
        }
        16 => CliCommand::cap(
            &["fixture", "check"],
            gen_check_flags(g, true),
            g.bool_with(0.1),
        ),
        17 => CliCommand::cap(
            &["fixture", "flagsets"],
            gen_flagsets_flags(g, true),
            g.bool_with(0.15),
        ),
        _ => CliCommand::Capability {
            path: vec![
                pick(g, &["fixture", "unknown", "call", "watch"]),
                pick(g, &["nope", "hidden", "echo"]),
            ],
            flags: vec![],
            separator: g.bool_with(0.25),
            trailing: if g.bool_with(0.3) {
                vec![pick(g, &["extra", "--text"])]
            } else {
                vec![]
            },
            help: false,
        },
    }
}

fn generate_alias_command(g: &mut Source) -> CliCommand {
    match g.int(0u8..=17) {
        0 => CliCommand::alias(
            &["say"],
            vec![],
            maybe_single_flag(g, 0.85, "--text", SAMPLE_STRINGS, 0.3),
            false,
            g.bool_with(0.1),
        ),
        1 => CliCommand::alias(
            &["--hello"],
            vec![],
            maybe_single_flag(g, 0.2, "--text", &["override"], 0.0),
            false,
            g.bool_with(0.15),
        ),
        2 => CliCommand::alias(
            &["quick"],
            vec![],
            gen_flags_for_flags_cap(g, false),
            false,
            g.bool_with(0.1),
        ),
        3 => CliCommand::alias(
            &["fixture"],
            vec![],
            gen_flags_for_flags_cap(g, false),
            false,
            g.bool_with(0.1),
        ),
        4 => CliCommand::alias(
            &["notes", "add"],
            vec![],
            vec![FlagArg::val(
                "--text",
                pick(g, SAMPLE_STRINGS),
                g.bool_with(0.3),
            )],
            false,
            g.bool_with(0.1),
        ),
        5 => CliCommand::alias(
            &["notes", "loud"],
            vec![],
            maybe_single_flag(g, 0.85, "--text", SAMPLE_STRINGS, 0.3),
            false,
            g.bool_with(0.1),
        ),
        6 => CliCommand::alias(
            &["shout", "hello"],
            vec![],
            vec![],
            false,
            g.bool_with(0.15),
        ),
        7 => CliCommand::alias(
            &["fixed-note"],
            vec![],
            if g.bool_with(0.5) {
                vec![FlagArg::bare("--loud")]
            } else {
                vec![]
            },
            false,
            g.bool_with(0.1),
        ),
        8 => {
            let mut positionals = vec![pick(g, &["fast", "slow", "invalid"])];
            if g.bool_with(0.6) {
                positionals.push(pick(g, SAMPLE_STRINGS));
            }
            let sep = g.bool_with(0.25) || positionals.iter().any(|p| p.starts_with('-'));
            CliCommand::alias(
                &["pick"],
                positionals,
                maybe_single_flag(g, 0.4, "--count", &["1", "5", "bad"], 0.0),
                sep,
                g.bool_with(0.1),
            )
        }
        9 => {
            let n = g.int(0usize..=3);
            let positionals: Vec<String> = (0..n)
                .map(|_| pick(g, &["1", "2", "10", "-3", "bad"]))
                .collect();
            let sep = g.bool_with(0.25) || positionals.iter().any(|p| p.starts_with('-'));
            CliCommand::alias(&["steps"], positionals, vec![], sep, g.bool_with(0.1))
        }
        10 => {
            let text = pick(g, SAMPLE_STRINGS);
            let sep = text.starts_with('-') || g.bool_with(0.2);
            CliCommand::alias(&["page"], vec![text], vec![], sep, false)
        }
        11 => {
            let text = pick(g, SAMPLE_STRINGS);
            let sep = text.starts_with('-') || g.bool_with(0.2);
            CliCommand::alias(
                &["read"],
                vec![text],
                maybe_single_flag(g, 0.4, "--data", &["{}", "{\"n\":2}", "{bad"], 0.0),
                sep,
                false,
            )
        }
        12 => CliCommand::alias(
            &["ticks-to"],
            vec![pick(g, &["0", "1", "3", "-1", "bad"])],
            maybe_single_flag(g, 0.4, "--cursor", &["0", "1", "2"], 0.0),
            false,
            false,
        ),
        13 => CliCommand::alias(
            &["ticks"],
            vec![],
            maybe_single_flag(g, 0.4, "--max-age-ms", &["100", "0", "-1", "bad"], 0.0),
            false,
            false,
        ),
        14 => CliCommand::Alias {
            words: vec![pick(g, &["raw", "notes", "echoes"])],
            positionals: vec![pick(g, &["{}", "{\"k\":\"v\"}", "[]", "{bad"])],
            flags: vec![],
            separator: false,
            help: false,
        },
        15 => {
            let path = pick(g, CHECK_PATHS);
            let sep = path.starts_with('-') || g.bool_with(0.15);
            CliCommand::alias(
                &["check"],
                vec![path],
                gen_check_flags(g, false),
                sep,
                g.bool_with(0.1),
            )
        }
        16 => {
            let unfixed = g.bool_with(0.5);
            CliCommand::alias(
                if unfixed {
                    &["flagsets"]
                } else {
                    &["flagsets-fixed"]
                },
                vec![],
                gen_flagsets_flags(g, unfixed),
                false,
                g.bool_with(0.15),
            )
        }
        _ => CliCommand::Alias {
            words: vec![pick(g, &["held-keys", "broken-ticks", "pages", "list"])],
            positionals: vec![],
            flags: maybe_single_flag(g, 0.5, "--count", &["4"], 0.0),
            separator: false,
            help: false,
        },
    }
}

fn generate_cli_command(g: &mut Source) -> CliCommand {
    match g.int(0u8..=99) {
        0..=5 => CliCommand::List {
            help: g.bool_with(0.25),
        },
        6..=15 => CliCommand::DefaultAlias {
            flags: gen_flags_for_flags_cap(g, false),
            help: g.bool_with(0.15),
        },
        16..=52 => generate_capability_command(g),
        53..=82 => generate_alias_command(g),
        83..=92 => CliCommand::GenericCall {
            id: pick(
                g,
                &[
                    "fixture.echo",
                    "fixture.check",
                    "fixture.refuse",
                    "fixture.crash",
                    "fixture.guard",
                    "fixture.flags",
                    "fixture.flagsets",
                    "fixture.raw",
                    "fixture.document",
                    "fixture.pages",
                    "fixture.repeat",
                    "fixture.hidden",
                    "fixture.unknown",
                ],
            ),
            json_arg: g.bool_with(0.85).then(|| {
                pick(
                    g,
                    &[
                        "{}",
                        "{\"text\":\"hi\"}",
                        "{\"text\":123}",
                        "{\"path\":\"good\"}",
                        "{\"path\":\"bad\"}",
                        "{\"path\":\"warning\",\"strict\":true}",
                        "{\"path\":\"ordinary\"}",
                        "{\"path\":\"invalid\"}",
                        "{\"mode\":\"fast\"}",
                        "{\"endpoint\":{\"address\":\"tcp://a\"},\"webhook\":{\"cert\":\"c\",\"key\":\"k\"}}",
                        "{\"kind\":\"unauthenticated\"}",
                        "{\"kind\":\"forbidden\"}",
                        "{\"kind\":\"rate-limited\",\"retryAfterSeconds\":42}",
                        "{\"count\":5,\"where\":[{\"field\":\"parity\",\"op\":\"=\",\"values\":[\"even\"]}]}",
                        "{\"items\":[\"a\"]}",
                        "{\"items\":[]}",
                        "[]",
                        "{bad",
                    ],
                )
            }),
        },
        _ => {
            let id = pick(
                g,
                &[
                    "fixture.ticks",
                    "fixture.broken",
                    "fixture.guarded",
                    "fixture.echoes",
                    "fixture.secret",
                    "fixture.nope",
                ],
            );
            let mut flags = Vec::new();
            let mut json_arg = None;
            if id == "fixture.ticks" && g.bool_with(0.85) {
                flags.push(FlagArg::val(
                    "--count",
                    pick(g, &["0", "2", "3", "-1", "bad"]),
                    g.bool_with(0.3),
                ));
                push_flag(g, &mut flags, 0.4, "--cursor", &["0", "1", "5"], 0.0);
                push_flag(g, &mut flags, 0.3, "--max-age-ms", &["100", "-5", "bad"], 0.0);
            } else if id == "fixture.guarded" {
                push_flag(
                    g,
                    &mut flags,
                    0.9,
                    "--kind",
                    &["unauthenticated", "forbidden", "rate-limited", "bad"],
                    0.3,
                );
                let retry_flag = pick(
                    g,
                    &[
                        "--retry-after-seconds",
                        "--retryAfterSeconds",
                        "--retry_after_seconds",
                    ],
                );
                push_flag(
                    g,
                    &mut flags,
                    0.45,
                    &retry_flag,
                    &["0", "42", "-1", "abc"],
                    0.3,
                );
            } else if id == "fixture.echoes" {
                json_arg = Some(pick(g, &["{}", "{\"x\":1}", "{bad"]));
            }
            CliCommand::GenericWatch {
                id,
                json_arg,
                flags,
            }
        }
    }
}

fn shrink_string(s: &str, out: &mut Vec<String>) {
    if !s.is_empty() {
        out.push(String::new());
        if s.len() > 1 {
            let half = s.floor_char_boundary(s.len() / 2);
            if half > 0 && half < s.len() {
                out.push(s[..half].to_owned());
            }
        }
    }
}

fn shrink_flags(flags: &[FlagArg]) -> Vec<Vec<FlagArg>> {
    let mut out = Vec::new();
    for i in 0..flags.len() {
        let mut without = flags.to_vec();
        without.remove(i);
        out.push(without);
        if flags[i].equals_form {
            let mut simplified = flags.to_vec();
            simplified[i].equals_form = false;
            out.push(simplified);
        }
        if let Some(val) = &flags[i].value {
            let mut smaller = Vec::new();
            shrink_string(val, &mut smaller);
            for cand in smaller {
                let mut next = flags.to_vec();
                next[i].value = Some(cand);
                out.push(next);
            }
        }
    }
    out
}

pub fn shrink_cli_command(
    cmd: &CliCommand,
    visit: &mut dyn FnMut(CliCommand) -> ControlFlow<()>,
) -> ControlFlow<()> {
    let orig_size = cli_size(cmd);
    let mut emit = |cand: CliCommand| -> ControlFlow<()> {
        if is_valid_cli_command(&cand) && cli_size(&cand) < orig_size {
            visit(cand)?;
        }
        ControlFlow::Continue(())
    };

    if !matches!(cmd, CliCommand::List { .. }) {
        emit(CliCommand::List { help: false })?;
    }

    let mut shrink_with = |mutate: &dyn Fn(&mut CliCommand)| -> ControlFlow<()> {
        let mut cand = cmd.clone();
        mutate(&mut cand);
        emit(cand)
    };

    match cmd {
        CliCommand::List { help: true } => emit(CliCommand::List { help: false })?,
        CliCommand::List { help: false } => {}
        CliCommand::DefaultAlias { flags, help } => {
            if *help {
                shrink_with(&|c| {
                    if let CliCommand::DefaultAlias { help, .. } = c {
                        *help = false;
                    }
                })?;
            }
            for next_flags in shrink_flags(flags) {
                emit(CliCommand::DefaultAlias {
                    flags: next_flags,
                    help: *help,
                })?;
            }
        }
        CliCommand::Capability {
            flags,
            separator,
            trailing: tail,
            help,
            ..
        }
        | CliCommand::Alias {
            flags,
            separator,
            positionals: tail,
            help,
            ..
        } => {
            if *help {
                shrink_with(&|c| match c {
                    CliCommand::Capability { help, .. } | CliCommand::Alias { help, .. } => {
                        *help = false;
                    }
                    _ => {}
                })?;
            }
            if *separator {
                shrink_with(&|c| match c {
                    CliCommand::Capability { separator, .. }
                    | CliCommand::Alias { separator, .. } => *separator = false,
                    _ => {}
                })?;
            }
            for i in 0..tail.len() {
                shrink_with(&|c| match c {
                    CliCommand::Capability { trailing, .. } => {
                        trailing.remove(i);
                    }
                    CliCommand::Alias { positionals, .. } => {
                        positionals.remove(i);
                    }
                    _ => {}
                })?;
            }
            for next_flags in shrink_flags(flags) {
                let mut cand = cmd.clone();
                match &mut cand {
                    CliCommand::Capability { flags, .. } | CliCommand::Alias { flags, .. } => {
                        *flags = next_flags;
                    }
                    _ => {}
                }
                emit(cand)?;
            }
        }
        CliCommand::GenericCall { json_arg, .. } => {
            if json_arg.is_some() {
                shrink_with(&|c| {
                    if let CliCommand::GenericCall { json_arg, .. } = c {
                        *json_arg = None;
                    }
                })?;
            }
        }
        CliCommand::GenericWatch {
            id,
            json_arg,
            flags,
        } => {
            if json_arg.is_some() {
                emit(CliCommand::GenericWatch {
                    id: id.clone(),
                    json_arg: None,
                    flags: flags.clone(),
                })?;
            }
            for next_flags in shrink_flags(flags) {
                emit(CliCommand::GenericWatch {
                    id: id.clone(),
                    json_arg: json_arg.clone(),
                    flags: next_flags,
                })?;
            }
        }
    }
    ControlFlow::Continue(())
}

fn mutate_cli_command(cmd: &CliCommand, g: &mut Source) -> CliCommand {
    if g.bool_with(0.4) {
        return generate_cli_command(g);
    }
    let mut next = cmd.clone();
    match &mut next {
        CliCommand::List { help } => *help = !*help,
        CliCommand::DefaultAlias { flags, help } => {
            if g.bool_with(0.3) {
                *help = !*help;
            } else if !flags.is_empty() && g.bool() {
                flags.remove(g.index(flags.len()));
            } else {
                *flags = gen_flags_for_flags_cap(g, false);
            }
        }
        CliCommand::Capability {
            flags,
            help,
            separator,
            ..
        }
        | CliCommand::Alias {
            flags,
            help,
            separator,
            ..
        } => {
            if g.bool_with(0.25) {
                *help = !*help;
            } else if g.bool_with(0.25) {
                *separator = !*separator;
            } else if !flags.is_empty() && g.bool() {
                let idx = g.index(flags.len());
                flags[idx].equals_form = !flags[idx].equals_form;
            } else {
                return generate_cli_command(g);
            }
        }
        CliCommand::GenericCall { json_arg, .. } => {
            *json_arg = if json_arg.is_some() && g.bool() {
                None
            } else {
                Some(pick(g, &["{}", "{\"text\":\"m\"}", "{bad"]))
            };
        }
        CliCommand::GenericWatch { flags, .. } => {
            if !flags.is_empty() && g.bool() {
                flags.remove(g.index(flags.len()));
            } else {
                return generate_cli_command(g);
            }
        }
    }
    if is_valid_cli_command(&next) {
        next
    } else {
        generate_cli_command(g)
    }
}

pub fn cli_command_gen() -> BoxGen<CliCommand> {
    generate_cli_command
        .with_shrink(shrink_cli_command)
        .with_mutate(mutate_cli_command)
        .boxed()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliResult {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub struct RustCliRunner {
    rt: Runtime,
    app: Arc<acid_cat_core::Application<Fixture>>,
}

impl Default for RustCliRunner {
    fn default() -> Self {
        Self::new()
    }
}

impl RustCliRunner {
    pub fn new() -> Self {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("build tokio runtime for rust CLI runner");
        RustCliRunner {
            rt,
            app: fixture_app(),
        }
    }

    pub fn run(&self, args: &[String]) -> CliResult {
        let out = Arc::new(Mutex::new(String::new()));
        let err = Arc::new(Mutex::new(String::new()));
        let (out_line, out_raw, err_line) = (out.clone(), out.clone(), err.clone());
        let mut io = CliIo {
            stdout: Box::new(move |text| {
                let mut buf = out_line.lock().unwrap();
                buf.push_str(text);
                buf.push('\n');
            }),
            stderr: Box::new(move |text| {
                let mut buf = err_line.lock().unwrap();
                buf.push_str(text);
                buf.push('\n');
            }),
            write: Box::new(move |text| out_raw.lock().unwrap().push_str(text)),
            stdin: Box::new(|| Ok(Vec::new())),
            cancel: CancellationToken::new(),
        };
        let options = CliOptions::new("fixture", "0.0.0");
        let code = self
            .rt
            .block_on(run_cli(
                &self.app,
                Arc::new(Fixture::default()),
                &options,
                args,
                &mut io,
            ))
            .expect("fixture CLI options are valid");
        let stdout = out.lock().unwrap().clone();
        let stderr = err.lock().unwrap().clone();
        CliResult {
            code,
            stdout,
            stderr,
        }
    }
}

pub struct WorkerCliRunner {
    worker: Mutex<JsonLineWorker>,
}

impl WorkerCliRunner {
    pub fn core_ts() -> Self {
        WorkerCliRunner {
            worker: Mutex::new(spawn_node_worker(&["cli-ts"])),
        }
    }

    pub fn core_effect() -> Self {
        WorkerCliRunner {
            worker: Mutex::new(spawn_effect_cli_worker()),
        }
    }

    pub fn broken(fault: &str) -> Self {
        WorkerCliRunner {
            worker: Mutex::new(spawn_node_worker(&["cli-broken", fault])),
        }
    }

    pub fn run(&self, args: &[String]) -> CliResult {
        let reply = self
            .worker
            .lock()
            .unwrap()
            .call(&serde_json::json!({ "args": args }));
        CliResult {
            code: reply["code"].as_i64().expect("worker exit code") as i32,
            stdout: reply["stdout"].as_str().unwrap_or("").to_owned(),
            stderr: reply["stderr"].as_str().unwrap_or("").to_owned(),
        }
    }
}

pub struct GoCliRunner {
    bin: std::path::PathBuf,
}

impl Default for GoCliRunner {
    fn default() -> Self {
        Self::new()
    }
}

impl GoCliRunner {
    pub fn new() -> Self {
        GoCliRunner {
            bin: core_go_fixture_binary(),
        }
    }

    pub fn run(&self, args: &[String]) -> CliResult {
        let output = Command::new(&self.bin)
            .arg("cli")
            .args(args)
            .stdin(std::process::Stdio::null())
            .output()
            .expect("run core-go fixture cli");
        CliResult {
            code: output.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        }
    }
}

pub struct BloodCliRunner {
    bin: std::path::PathBuf,
}

impl Default for BloodCliRunner {
    fn default() -> Self {
        Self::new()
    }
}

impl BloodCliRunner {
    pub fn new() -> Self {
        BloodCliRunner {
            bin: core_blood_fixture_binary(),
        }
    }

    pub fn run(&self, args: &[String]) -> CliResult {
        let output = Command::new(&self.bin)
            .arg("cli")
            .args(args)
            .stdin(std::process::Stdio::null())
            .output()
            .expect("run core-blood fixture cli");
        CliResult {
            code: output.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        }
    }
}

fn normalize_json(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut sorted = serde_json::Map::new();
            for key in keys {
                sorted.insert(key.clone(), normalize_json(&map[key]));
            }
            Value::Object(sorted)
        }
        Value::Array(items) => Value::Array(items.iter().map(normalize_json).collect()),
        Value::Number(num) => match num.as_f64() {
            Some(f) if f == 0.0 => serde_json::json!(0),
            Some(f) if f.fract() == 0.0 && f.abs() < 1e15 => serde_json::json!(f as i64),
            _ => Value::Number(num.clone()),
        },
        _ => value.clone(),
    }
}

fn normalize_list_output(stdout: &str) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(stdout).map_err(|err| format!("list stdout is not JSON: {err}"))?;
    let arr = value
        .as_array()
        .ok_or_else(|| "list stdout is not a JSON array".to_owned())?;
    let mut entries: Vec<Value> = arr.iter().map(normalize_json).collect();
    entries.sort_by(|a, b| {
        let ka = a.get("id").and_then(Value::as_str).unwrap_or("");
        let kb = b.get("id").and_then(Value::as_str).unwrap_or("");
        ka.cmp(kb)
    });
    Ok(Value::Array(entries))
}

fn normalize_occurrences(stdout: &str) -> Result<Vec<Value>, String> {
    stdout
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let mut parsed: Value = serde_json::from_str(line)
                .map_err(|err| format!("occurrence line is not JSON: {err}: {line}"))?;
            if let Some(obj) = parsed.as_object_mut() {
                obj.remove("timestamp");
                if obj.get("name").and_then(Value::as_str) != Some("fixture.ticks") {
                    obj.remove("eventId");
                }
            }
            Ok(normalize_json(&parsed))
        })
        .collect()
}

fn call_failure_kind(stderr: &str) -> Option<String> {
    let Value::Object(map) = serde_json::from_str::<Value>(stderr.trim()).ok()? else {
        return None;
    };
    map.get("kind").and_then(Value::as_str).map(str::to_owned)
}

fn assert_error_exit(name: &str, res: &CliResult, is_event: bool, args: &[String]) {
    if !is_event || res.code != 5 {
        assert!(
            res.stdout.is_empty(),
            "{name} wrote stdout on error exit {} for args {args:?}: {:?}",
            res.code,
            res.stdout
        );
    }
    assert!(
        !res.stderr.trim().is_empty(),
        "{name} wrote empty stderr on error exit {} for args {args:?}",
        res.code
    );
}

fn assert_occurrences_equal(
    label: &str,
    reference_name: &str,
    reference: &CliResult,
    name: &str,
    res: &CliResult,
    args: &[String],
) {
    let ref_occ = normalize_occurrences(&reference.stdout).expect("reference occurrences parse");
    let other_occ = normalize_occurrences(&res.stdout).expect("other occurrences parse");
    assert_eq!(
        other_occ, ref_occ,
        "{label} mismatch for args {args:?}: {name} vs {reference_name}"
    );
}

pub fn assert_cli_agreement(
    cmd: &CliCommand,
    reference_name: &str,
    reference: &CliResult,
    others: &[(&str, &CliResult)],
) {
    let args = cmd.to_args();
    let is_event = cmd.is_event_invocation();
    let is_doc = cmd.is_document_invocation();
    let is_help = cmd.is_help_invocation();
    let is_check = cmd.is_check_invocation();

    assert!(
        matches!(reference.code, 0..=8),
        "{reference_name} gave unexpected exit code {} for args {args:?}",
        reference.code
    );
    if matches!(reference.code, 2..=8) {
        assert_error_exit(reference_name, reference, is_event, &args);
    }
    if is_check && reference.code == 1 {
        assert!(
            reference.stderr.trim().is_empty(),
            "{reference_name} wrote stderr on negative verdict for args {args:?}: {:?}",
            reference.stderr
        );
        let parsed: Value = serde_json::from_str(&reference.stdout).unwrap_or_else(|err| {
            panic!(
                "{reference_name} negative verdict stdout is not JSON for args {args:?}: {err}: {:?}",
                reference.stdout
            )
        });
        let valid_view = parsed.as_i64().is_some_and(|line| line >= 1);
        let valid_report = parsed.get("passed") == Some(&Value::Bool(false))
            && parsed.get("path").is_some_and(Value::is_string)
            && parsed
                .get("line")
                .and_then(Value::as_i64)
                .is_some_and(|line| line >= 1);
        assert!(
            valid_view || valid_report,
            "{reference_name} negative verdict report had unexpected shape for args {args:?}: {parsed}"
        );
    }

    for (name, res) in others {
        assert_eq!(
            res.code, reference.code,
            "exit code mismatch for args {args:?}: {name}={} (stdout={:?}, stderr={:?}) vs {reference_name}={} (stdout={:?}, stderr={:?})",
            res.code, res.stdout, res.stderr, reference.code, reference.stdout, reference.stderr
        );

        if matches!(res.code, 2..=8) {
            assert_error_exit(name, res, is_event, &args);
            if let (Some(ref_kind), Some(other_kind)) = (
                call_failure_kind(&reference.stderr),
                call_failure_kind(&res.stderr),
            ) {
                assert_eq!(
                    other_kind, ref_kind,
                    "call-failure kind mismatch for args {args:?}: {name}={other_kind} vs {reference_name}={ref_kind}"
                );
            }
            if is_event && res.code == 5 {
                assert_occurrences_equal(
                    "event occurrences before internal end",
                    reference_name,
                    reference,
                    name,
                    res,
                    &args,
                );
            }
            continue;
        }

        if is_help && res.code == 0 {
            assert!(
                !reference.stdout.trim().is_empty() && !res.stdout.trim().is_empty(),
                "help stdout must be non-empty for args {args:?}"
            );
            continue;
        }

        if is_doc && res.code == 0 {
            assert_eq!(
                res.stdout, reference.stdout,
                "document bytes mismatch for args {args:?}: {name}={:?} vs {reference_name}={:?}",
                res.stdout, reference.stdout
            );
            continue;
        }

        if matches!(cmd, CliCommand::List { help: false }) && res.code == 0 {
            let ref_list = normalize_list_output(&reference.stdout).expect("reference list JSON");
            let other_list = normalize_list_output(&res.stdout).expect("other list JSON");
            assert_eq!(
                other_list, ref_list,
                "list output mismatch for args {args:?}: {name} vs {reference_name}"
            );
            continue;
        }

        if is_event && res.code == 0 {
            assert_occurrences_equal(
                "event occurrences",
                reference_name,
                reference,
                name,
                res,
                &args,
            );
            continue;
        }

        if is_check && res.code == 1 {
            assert!(
                res.stderr.trim().is_empty(),
                "{name} wrote stderr on negative verdict for args {args:?}: {:?}",
                res.stderr
            );
        }

        if reference.stdout.trim().is_empty() {
            assert!(
                res.stdout.trim().is_empty(),
                "stdout mismatch (expected empty) for args {args:?}: {name}={:?} vs {reference_name}={:?}",
                res.stdout,
                reference.stdout
            );
        } else {
            let ref_json: Value = serde_json::from_str(&reference.stdout).unwrap_or_else(|err| {
                panic!(
                    "{reference_name} stdout is not JSON for args {args:?}: {err}: {:?}",
                    reference.stdout
                )
            });
            let other_json: Value = serde_json::from_str(&res.stdout).unwrap_or_else(|err| {
                panic!(
                    "{name} stdout is not JSON for args {args:?}: {err}: {:?}",
                    res.stdout
                )
            });
            assert_eq!(
                normalize_json(&other_json),
                normalize_json(&ref_json),
                "JSON output mismatch for args {args:?}: {name} vs {reference_name}"
            );
        }
    }
}
