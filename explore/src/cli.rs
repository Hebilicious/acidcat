use std::ops::ControlFlow;
use std::process::Command;
use std::sync::{Arc, Mutex};

use acid_cat_core::cli::{CliIo, CliOptions, run_cli};
use ephyra::{BoxGen, GenExt, Source};
use serde_json::Value;
use tokio::runtime::Runtime;
use tokio_util::sync::CancellationToken;

use crate::fixture::{Fixture, fixture_app};
use crate::workers::{
    JsonLineWorker, core_go_fixture_binary, spawn_effect_cli_worker, spawn_node_worker,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FlagArg {
    pub name: String,
    pub value: Option<String>,
    pub equals_form: bool,
}

impl FlagArg {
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

impl CliCommand {
    pub fn to_args(&self) -> Vec<String> {
        let mut out = Vec::new();
        match self {
            CliCommand::List { help } => {
                out.push("list".into());
                if *help {
                    out.push("--help".into());
                }
            }
            CliCommand::DefaultAlias { flags, help } => {
                for flag in flags {
                    flag.push_args(&mut out);
                }
                if *help {
                    out.push("--help".into());
                }
            }
            CliCommand::Capability {
                path,
                flags,
                separator,
                trailing,
                help,
            } => {
                if *separator {
                    out.push("--".into());
                }
                out.extend(path.iter().cloned());
                for flag in flags {
                    flag.push_args(&mut out);
                }
                if *help {
                    out.push("--help".into());
                }
                out.extend(trailing.iter().cloned());
            }
            CliCommand::Alias {
                words,
                positionals,
                flags,
                separator,
                help,
            } => {
                if *separator {
                    out.push("--".into());
                }
                out.extend(words.iter().cloned());
                for flag in flags {
                    flag.push_args(&mut out);
                }
                if *help {
                    out.push("--help".into());
                }
                out.extend(positionals.iter().cloned());
            }
            CliCommand::GenericCall { id, json_arg } => {
                out.push("call".into());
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
                out.push("watch".into());
                out.push(id.clone());
                if let Some(arg) = json_arg {
                    out.push(arg.clone());
                }
                for flag in flags {
                    flag.push_args(&mut out);
                }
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

fn is_repeatable_flag(name: &str) -> bool {
    matches!(name, "--steps" | "--tags" | "--where" | "--items")
}

fn canonical_flag_key(name: &str) -> &str {
    name.strip_prefix("--no-")
        .unwrap_or_else(|| name.strip_prefix("--").unwrap_or(name))
}

fn has_no_duplicate_scalar_flags(flags: &[FlagArg]) -> bool {
    let mut seen = std::collections::HashSet::new();
    for flag in flags {
        if !is_repeatable_flag(&flag.name) && !seen.insert(canonical_flag_key(&flag.name)) {
            return false;
        }
    }
    true
}

pub fn is_valid_cli_command(cmd: &CliCommand) -> bool {
    let valid_flag = |f: &FlagArg| f.name.starts_with('-') && !f.name.is_empty();
    match cmd {
        CliCommand::List { .. } => true,
        CliCommand::DefaultAlias { flags, .. } => {
            flags.len() <= 5 && flags.iter().all(valid_flag) && has_no_duplicate_scalar_flags(flags)
        }
        CliCommand::Capability {
            path,
            flags,
            trailing,
            ..
        } => {
            !path.is_empty()
                && path.len() <= 3
                && path.iter().all(|s| !s.is_empty())
                && flags.len() <= 5
                && flags.iter().all(valid_flag)
                && has_no_duplicate_scalar_flags(flags)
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
                && flags.len() <= 5
                && flags.iter().all(valid_flag)
                && has_no_duplicate_scalar_flags(flags)
        }
        CliCommand::GenericCall { id, json_arg } => {
            !id.is_empty()
                && !(id == "fixture.hold"
                    && json_arg
                        .as_deref()
                        .is_some_and(|j| j.contains("\"key\":\"")))
        }
        CliCommand::GenericWatch { id, flags, .. } => {
            !id.is_empty()
                && id != "fixture.watch"
                && flags.len() <= 5
                && flags.iter().all(valid_flag)
                && has_no_duplicate_scalar_flags(flags)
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
    "tags=three,five",
    "tags!=five",
    "n=2,4,6",
    "n!=1,3",
    "n=bad",
    "unknown=1",
    "parity=",
    "badfilter",
];

fn pick_str(g: &mut Source, choices: &[&str]) -> String {
    choices[g.index(choices.len())].to_owned()
}

fn gen_flags_for_flags_cap(g: &mut Source, include_mode: bool) -> Vec<FlagArg> {
    let mut flags = Vec::new();
    let mut used = std::collections::HashSet::new();
    if include_mode && g.bool_with(0.85) {
        let mode = pick_str(g, &["fast", "slow", "invalid"]);
        used.insert("mode");
        flags.push(FlagArg {
            name: "--mode".into(),
            value: Some(mode),
            equals_form: g.bool_with(0.3),
        });
    }
    let extra_count = g.int(0usize..=3);
    for _ in 0..extra_count {
        if flags.len() >= 5 {
            break;
        }
        let kind = g.int(0u8..=7);
        let flag = match kind {
            0 if used.insert("count") => FlagArg {
                name: "--count".into(),
                value: Some(pick_str(g, &["0", "1", "-5", "42", "2.0", "2.5", "abc"])),
                equals_form: g.bool_with(0.3),
            },
            1 if used.insert("ratio") => FlagArg {
                name: "--ratio".into(),
                value: Some(pick_str(g, &["0", "0.5", "-1.25", "10", "nan", "abc"])),
                equals_form: g.bool_with(0.3),
            },
            2 if used.insert("label") => FlagArg {
                name: "--label".into(),
                value: Some(pick_str(g, SAMPLE_STRINGS)),
                equals_form: g.bool_with(0.3),
            },
            3 if used.insert("verbose") => FlagArg {
                name: "--verbose".into(),
                value: None,
                equals_form: false,
            },
            4 if used.insert("extra") => FlagArg {
                name: "--extra".into(),
                value: Some(pick_str(
                    g,
                    &["{}", "{\"a\":1}", "{\"nested\":{\"b\":true}}", "[]", "{bad"],
                )),
                equals_form: g.bool_with(0.3),
            },
            5 => FlagArg {
                name: "--steps".into(),
                value: Some(pick_str(g, &["1", "2", "-3", "[]", "[1,2]", "nope"])),
                equals_form: g.bool_with(0.3),
            },
            6 => FlagArg {
                name: "--tags".into(),
                value: Some(pick_str(g, &["alpha", "beta", "[]", "[\"x\",\"y\"]"])),
                equals_form: g.bool_with(0.3),
            },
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

fn generate_cli_command(g: &mut Source) -> CliCommand {
    let branch = g.int(0u8..=99);
    match branch {
        0..=5 => CliCommand::List {
            help: g.bool_with(0.25),
        },
        6..=15 => CliCommand::DefaultAlias {
            flags: gen_flags_for_flags_cap(g, false),
            help: g.bool_with(0.15),
        },
        16..=52 => {
            let cap = g.int(0u8..=15);
            match cap {
                0 => CliCommand::Capability {
                    path: vec!["fixture".into(), "echo".into()],
                    flags: if g.bool_with(0.85) {
                        vec![FlagArg {
                            name: "--text".into(),
                            value: Some(pick_str(g, SAMPLE_STRINGS)),
                            equals_form: g.bool_with(0.35),
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    trailing: vec![],
                    help: g.bool_with(0.1),
                },
                1 => CliCommand::Capability {
                    path: vec!["fixture".into(), "refuse".into()],
                    flags: vec![],
                    separator: false,
                    trailing: vec![],
                    help: g.bool_with(0.1),
                },
                2 => CliCommand::Capability {
                    path: vec!["fixture".into(), "crash".into()],
                    flags: vec![],
                    separator: false,
                    trailing: vec![],
                    help: g.bool_with(0.1),
                },
                3 => CliCommand::Capability {
                    path: vec!["fixture".into(), "flags".into()],
                    flags: gen_flags_for_flags_cap(g, true),
                    separator: false,
                    trailing: vec![],
                    help: g.bool_with(0.08),
                },
                4 => {
                    let mut flags = Vec::new();
                    if g.bool_with(0.85) {
                        flags.push(FlagArg {
                            name: "--text".into(),
                            value: Some(pick_str(g, SAMPLE_STRINGS)),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    if g.bool_with(0.5) {
                        flags.push(FlagArg {
                            name: "--loud".into(),
                            value: None,
                            equals_form: false,
                        });
                    }
                    CliCommand::Capability {
                        path: vec!["fixture".into(), "note".into()],
                        flags,
                        separator: false,
                        trailing: vec![],
                        help: g.bool_with(0.1),
                    }
                }
                5 => CliCommand::Capability {
                    path: vec!["fixture".into(), "document".into()],
                    flags: if g.bool_with(0.85) {
                        vec![FlagArg {
                            name: "--text".into(),
                            value: Some(pick_str(g, SAMPLE_STRINGS)),
                            equals_form: g.bool_with(0.3),
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    trailing: vec![],
                    help: g.bool_with(0.1),
                },
                6 => {
                    let mut flags = Vec::new();
                    if g.bool_with(0.85) {
                        flags.push(FlagArg {
                            name: "--text".into(),
                            value: Some(pick_str(g, SAMPLE_STRINGS)),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    if g.bool_with(0.5) {
                        flags.push(FlagArg {
                            name: "--data".into(),
                            value: Some(pick_str(g, &["{}", "{\"k\":1}", "{bad"])),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    CliCommand::Capability {
                        path: vec!["fixture".into(), "read".into()],
                        flags,
                        separator: false,
                        trailing: vec![],
                        help: g.bool_with(0.1),
                    }
                }
                7 => {
                    let mut flags = Vec::new();
                    if g.bool_with(0.85) {
                        flags.push(FlagArg {
                            name: "--count".into(),
                            value: Some(pick_str(g, &["0", "5", "15", "25", "-1", "200", "2.5"])),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    if g.bool_with(0.45) {
                        flags.push(FlagArg {
                            name: "--limit".into(),
                            value: Some(pick_str(g, &["1", "3", "10", "0", "11", "abc"])),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    if g.bool_with(0.35) {
                        flags.push(FlagArg {
                            name: "--cursor".into(),
                            value: Some(pick_str(g, &["0", "3", "10", "bad"])),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    if g.bool_with(0.6) {
                        flags.push(FlagArg {
                            name: "--where".into(),
                            value: Some(pick_str(g, SAMPLE_FILTERS)),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    CliCommand::Capability {
                        path: vec!["fixture".into(), "pages".into()],
                        flags,
                        separator: false,
                        trailing: vec![],
                        help: g.bool_with(0.1),
                    }
                }
                8 => {
                    let mut flags = Vec::new();
                    let n = g.int(0usize..=3);
                    for _ in 0..n {
                        flags.push(FlagArg {
                            name: "--items".into(),
                            value: Some(pick_str(g, &["one", "two", "[]", "[\"a\",\"b\"]"])),
                            equals_form: g.bool_with(0.3),
                        });
                    }
                    CliCommand::Capability {
                        path: vec!["fixture".into(), "repeat".into()],
                        flags,
                        separator: false,
                        trailing: vec![],
                        help: false,
                    }
                }
                9 => CliCommand::Capability {
                    path: vec!["fixture".into(), "held".into()],
                    flags: vec![],
                    separator: false,
                    trailing: vec![],
                    help: false,
                },
                10 => CliCommand::Capability {
                    path: vec!["fixture".into(), "toggle".into()],
                    flags: vec![],
                    separator: false,
                    trailing: vec![],
                    help: false,
                },
                11 => CliCommand::Capability {
                    path: vec!["fixture".into(), "switch".into(), "set".into()],
                    flags: if g.bool_with(0.8) {
                        vec![FlagArg {
                            name: "--on".into(),
                            value: None,
                            equals_form: false,
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    trailing: vec![],
                    help: false,
                },
                12 => CliCommand::Capability {
                    path: vec!["fixture".into(), "release".into()],
                    flags: if g.bool_with(0.8) {
                        vec![FlagArg {
                            name: "--key".into(),
                            value: Some(pick_str(g, &["k1", "k2", ""])),
                            equals_form: g.bool_with(0.3),
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    trailing: vec![],
                    help: false,
                },
                13 => CliCommand::Capability {
                    path: vec!["fixture".into(), "starts".into()],
                    flags: vec![],
                    separator: false,
                    trailing: vec![],
                    help: false,
                },
                14 => CliCommand::Capability {
                    path: vec!["fixture".into(), "hold".into()],
                    flags: vec![],
                    separator: false,
                    trailing: vec![],
                    help: false,
                },
                _ => CliCommand::Capability {
                    path: vec![
                        pick_str(g, &["fixture", "unknown"]),
                        pick_str(g, &["nope", "hidden", "echo"]),
                    ],
                    flags: vec![],
                    separator: g.bool_with(0.25),
                    trailing: if g.bool_with(0.3) {
                        vec![pick_str(g, &["extra", "--text"])]
                    } else {
                        vec![]
                    },
                    help: false,
                },
            }
        }
        53..=82 => {
            let alias = g.int(0u8..=15);
            match alias {
                0 => CliCommand::Alias {
                    words: vec!["say".into()],
                    positionals: vec![],
                    flags: if g.bool_with(0.85) {
                        vec![FlagArg {
                            name: "--text".into(),
                            value: Some(pick_str(g, SAMPLE_STRINGS)),
                            equals_form: g.bool_with(0.3),
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    help: g.bool_with(0.1),
                },
                1 => CliCommand::Alias {
                    words: vec!["--hello".into()],
                    positionals: vec![],
                    flags: if g.bool_with(0.2) {
                        vec![FlagArg {
                            name: "--text".into(),
                            value: Some("override".into()),
                            equals_form: false,
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    help: g.bool_with(0.15),
                },
                2 => CliCommand::Alias {
                    words: vec!["quick".into()],
                    positionals: vec![],
                    flags: gen_flags_for_flags_cap(g, false),
                    separator: false,
                    help: g.bool_with(0.1),
                },
                3 => CliCommand::Alias {
                    words: vec!["fixture".into()],
                    positionals: vec![],
                    flags: gen_flags_for_flags_cap(g, false),
                    separator: false,
                    help: g.bool_with(0.1),
                },
                4 => CliCommand::Alias {
                    words: vec!["notes".into(), "add".into()],
                    positionals: vec![],
                    flags: vec![FlagArg {
                        name: "--text".into(),
                        value: Some(pick_str(g, SAMPLE_STRINGS)),
                        equals_form: g.bool_with(0.3),
                    }],
                    separator: false,
                    help: g.bool_with(0.1),
                },
                5 => CliCommand::Alias {
                    words: vec!["notes".into(), "loud".into()],
                    positionals: vec![],
                    flags: if g.bool_with(0.85) {
                        vec![FlagArg {
                            name: "--text".into(),
                            value: Some(pick_str(g, SAMPLE_STRINGS)),
                            equals_form: g.bool_with(0.3),
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    help: g.bool_with(0.1),
                },
                6 => CliCommand::Alias {
                    words: vec!["shout".into(), "hello".into()],
                    positionals: vec![],
                    flags: vec![],
                    separator: false,
                    help: g.bool_with(0.15),
                },
                7 => CliCommand::Alias {
                    words: vec!["fixed-note".into()],
                    positionals: vec![],
                    flags: if g.bool_with(0.5) {
                        vec![FlagArg {
                            name: "--loud".into(),
                            value: None,
                            equals_form: false,
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    help: g.bool_with(0.1),
                },
                8 => {
                    let mut positionals = vec![pick_str(g, &["fast", "slow", "invalid"])];
                    if g.bool_with(0.6) {
                        positionals.push(pick_str(g, SAMPLE_STRINGS));
                    }
                    let sep = g.bool_with(0.25) || positionals.iter().any(|p| p.starts_with('-'));
                    CliCommand::Alias {
                        words: vec!["pick".into()],
                        positionals,
                        flags: if g.bool_with(0.4) {
                            vec![FlagArg {
                                name: "--count".into(),
                                value: Some(pick_str(g, &["1", "5", "bad"])),
                                equals_form: false,
                            }]
                        } else {
                            vec![]
                        },
                        separator: sep,
                        help: g.bool_with(0.1),
                    }
                }
                9 => {
                    let n = g.int(0usize..=3);
                    let mut positionals = Vec::with_capacity(n);
                    for _ in 0..n {
                        positionals.push(pick_str(g, &["1", "2", "10", "-3", "bad"]));
                    }
                    let sep = g.bool_with(0.25) || positionals.iter().any(|p| p.starts_with('-'));
                    CliCommand::Alias {
                        words: vec!["steps".into()],
                        positionals,
                        flags: vec![],
                        separator: sep,
                        help: g.bool_with(0.1),
                    }
                }
                10 => {
                    let text = pick_str(g, SAMPLE_STRINGS);
                    let sep = text.starts_with('-') || g.bool_with(0.2);
                    CliCommand::Alias {
                        words: vec!["page".into()],
                        positionals: vec![text],
                        flags: vec![],
                        separator: sep,
                        help: false,
                    }
                }
                11 => {
                    let text = pick_str(g, SAMPLE_STRINGS);
                    let sep = text.starts_with('-') || g.bool_with(0.2);
                    CliCommand::Alias {
                        words: vec!["read".into()],
                        positionals: vec![text],
                        flags: if g.bool_with(0.4) {
                            vec![FlagArg {
                                name: "--data".into(),
                                value: Some(pick_str(g, &["{}", "{\"n\":2}", "{bad"])),
                                equals_form: false,
                            }]
                        } else {
                            vec![]
                        },
                        separator: sep,
                        help: false,
                    }
                }
                12 => CliCommand::Alias {
                    words: vec!["ticks-to".into()],
                    positionals: vec![pick_str(g, &["0", "1", "3", "-1", "bad"])],
                    flags: if g.bool_with(0.4) {
                        vec![FlagArg {
                            name: "--cursor".into(),
                            value: Some(pick_str(g, &["0", "1", "2"])),
                            equals_form: false,
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    help: false,
                },
                13 => CliCommand::Alias {
                    words: vec!["ticks".into()],
                    positionals: vec![],
                    flags: if g.bool_with(0.4) {
                        vec![FlagArg {
                            name: "--max-age-ms".into(),
                            value: Some(pick_str(g, &["100", "0", "-1", "bad"])),
                            equals_form: false,
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    help: false,
                },
                14 => CliCommand::Alias {
                    words: vec![pick_str(g, &["raw", "notes", "echoes"])],
                    positionals: vec![pick_str(g, &["{}", "{\"k\":\"v\"}", "[]", "{bad"])],
                    flags: vec![],
                    separator: false,
                    help: false,
                },
                _ => CliCommand::Alias {
                    words: vec![pick_str(g, &["held-keys", "broken-ticks", "pages"])],
                    positionals: vec![],
                    flags: if g.bool_with(0.5) {
                        vec![FlagArg {
                            name: "--count".into(),
                            value: Some("4".into()),
                            equals_form: false,
                        }]
                    } else {
                        vec![]
                    },
                    separator: false,
                    help: false,
                },
            }
        }
        83..=92 => {
            let id = pick_str(
                g,
                &[
                    "fixture.echo",
                    "fixture.refuse",
                    "fixture.crash",
                    "fixture.flags",
                    "fixture.raw",
                    "fixture.document",
                    "fixture.pages",
                    "fixture.repeat",
                    "fixture.hidden",
                    "fixture.unknown",
                ],
            );
            let json_arg = if g.bool_with(0.85) {
                Some(pick_str(
                    g,
                    &[
                        "{}",
                        "{\"text\":\"hi\"}",
                        "{\"text\":123}",
                        "{\"mode\":\"fast\"}",
                        "{\"count\":5,\"where\":[{\"field\":\"parity\",\"op\":\"=\",\"values\":[\"even\"]}]}",
                        "{\"items\":[\"a\"]}",
                        "{\"items\":[]}",
                        "[]",
                        "{bad",
                    ],
                ))
            } else {
                None
            };
            CliCommand::GenericCall { id, json_arg }
        }
        _ => {
            let id = pick_str(
                g,
                &[
                    "fixture.ticks",
                    "fixture.broken",
                    "fixture.echoes",
                    "fixture.secret",
                    "fixture.nope",
                ],
            );
            let mut flags = Vec::new();
            let mut json_arg = None;
            if id == "fixture.ticks" && g.bool_with(0.85) {
                flags.push(FlagArg {
                    name: "--count".into(),
                    value: Some(pick_str(g, &["0", "2", "3", "-1", "bad"])),
                    equals_form: g.bool_with(0.3),
                });
                if g.bool_with(0.4) {
                    flags.push(FlagArg {
                        name: "--cursor".into(),
                        value: Some(pick_str(g, &["0", "1", "5"])),
                        equals_form: false,
                    });
                }
                if g.bool_with(0.3) {
                    flags.push(FlagArg {
                        name: "--max-age-ms".into(),
                        value: Some(pick_str(g, &["100", "-5", "bad"])),
                        equals_form: false,
                    });
                }
            } else if id == "fixture.echoes" {
                json_arg = Some(pick_str(g, &["{}", "{\"x\":1}", "{bad"]));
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

    match cmd {
        CliCommand::List { help } => {
            if *help {
                emit(CliCommand::List { help: false })?;
            }
        }
        CliCommand::DefaultAlias { flags, help } => {
            emit(CliCommand::List { help: false })?;
            if *help {
                emit(CliCommand::DefaultAlias {
                    flags: flags.clone(),
                    help: false,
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
            path,
            flags,
            separator,
            trailing,
            help,
        } => {
            emit(CliCommand::List { help: false })?;
            if *help {
                emit(CliCommand::Capability {
                    path: path.clone(),
                    flags: flags.clone(),
                    separator: *separator,
                    trailing: trailing.clone(),
                    help: false,
                })?;
            }
            if *separator {
                emit(CliCommand::Capability {
                    path: path.clone(),
                    flags: flags.clone(),
                    separator: false,
                    trailing: trailing.clone(),
                    help: *help,
                })?;
            }
            for i in 0..trailing.len() {
                let mut next = trailing.clone();
                next.remove(i);
                emit(CliCommand::Capability {
                    path: path.clone(),
                    flags: flags.clone(),
                    separator: *separator,
                    trailing: next,
                    help: *help,
                })?;
            }
            for next_flags in shrink_flags(flags) {
                emit(CliCommand::Capability {
                    path: path.clone(),
                    flags: next_flags,
                    separator: *separator,
                    trailing: trailing.clone(),
                    help: *help,
                })?;
            }
        }
        CliCommand::Alias {
            words,
            positionals,
            flags,
            separator,
            help,
        } => {
            emit(CliCommand::List { help: false })?;
            if *help {
                emit(CliCommand::Alias {
                    words: words.clone(),
                    positionals: positionals.clone(),
                    flags: flags.clone(),
                    separator: *separator,
                    help: false,
                })?;
            }
            if *separator {
                emit(CliCommand::Alias {
                    words: words.clone(),
                    positionals: positionals.clone(),
                    flags: flags.clone(),
                    separator: false,
                    help: *help,
                })?;
            }
            for i in 0..positionals.len() {
                let mut next = positionals.clone();
                next.remove(i);
                emit(CliCommand::Alias {
                    words: words.clone(),
                    positionals: next,
                    flags: flags.clone(),
                    separator: *separator,
                    help: *help,
                })?;
            }
            for next_flags in shrink_flags(flags) {
                emit(CliCommand::Alias {
                    words: words.clone(),
                    positionals: positionals.clone(),
                    flags: next_flags,
                    separator: *separator,
                    help: *help,
                })?;
            }
        }
        CliCommand::GenericCall { id, json_arg } => {
            emit(CliCommand::List { help: false })?;
            if json_arg.is_some() {
                emit(CliCommand::GenericCall {
                    id: id.clone(),
                    json_arg: None,
                })?;
            }
        }
        CliCommand::GenericWatch {
            id,
            json_arg,
            flags,
        } => {
            emit(CliCommand::List { help: false })?;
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
        CliCommand::Alias {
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
                Some(pick_str(g, &["{}", "{\"text\":\"m\"}", "{bad"]))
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
        let app = fixture_app();
        RustCliRunner { rt, app }
    }

    pub fn run(&self, args: &[String]) -> CliResult {
        let out = Arc::new(Mutex::new(String::new()));
        let err = Arc::new(Mutex::new(String::new()));
        let out_line = out.clone();
        let out_raw = out.clone();
        let err_line = err.clone();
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
            write: Box::new(move |text| {
                out_raw.lock().unwrap().push_str(text);
            }),
            stdin: Box::new(|| Ok(Vec::new())),
            cancel: CancellationToken::new(),
        };
        let options = CliOptions::new("fixture", "0.0.0");
        let ctx = Arc::new(Fixture::default());
        let code = self
            .rt
            .block_on(run_cli(&self.app, ctx, &options, args, &mut io))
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
        Value::Number(num) => {
            if let Some(f) = num.as_f64() {
                if f == 0.0 {
                    serde_json::json!(0)
                } else if f.fract() == 0.0 && f.abs() < 1e15 {
                    serde_json::json!(f as i64)
                } else {
                    Value::Number(num.clone())
                }
            } else {
                Value::Number(num.clone())
            }
        }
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
    let mut items = Vec::new();
    for line in stdout.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let mut parsed: Value = serde_json::from_str(line)
            .map_err(|err| format!("occurrence line is not JSON: {err}: {line}"))?;
        if let Some(obj) = parsed.as_object_mut() {
            obj.remove("timestamp");
            let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
            if name != "fixture.ticks" {
                obj.remove("eventId");
            }
        }
        items.push(normalize_json(&parsed));
    }
    Ok(items)
}

fn call_failure_kind(stderr: &str) -> Option<String> {
    let trimmed = stderr.trim();
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed)
        && let Some(kind) = map.get("kind").and_then(Value::as_str)
    {
        return Some(kind.to_owned());
    }
    None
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

    assert!(
        matches!(reference.code, 0 | 1 | 2 | 3 | 4 | 5),
        "{reference_name} gave unexpected exit code {} for args {args:?}",
        reference.code
    );

    if matches!(reference.code, 2 | 3 | 4 | 5) {
        if !is_event || reference.code != 5 {
            assert!(
                reference.stdout.is_empty(),
                "{reference_name} wrote stdout on error exit {} for args {args:?}: {:?}",
                reference.code,
                reference.stdout
            );
        }
        assert!(
            !reference.stderr.trim().is_empty(),
            "{reference_name} wrote empty stderr on error exit {} for args {args:?}",
            reference.code
        );
    }

    for (name, res) in others {
        assert_eq!(
            res.code, reference.code,
            "exit code mismatch for args {args:?}: {name}={} (stdout={:?}, stderr={:?}) vs {reference_name}={} (stdout={:?}, stderr={:?})",
            res.code, res.stdout, res.stderr, reference.code, reference.stdout, reference.stderr
        );

        if matches!(res.code, 2 | 3 | 4 | 5) {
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
                let ref_occ =
                    normalize_occurrences(&reference.stdout).expect("reference occurrences parse");
                let other_occ =
                    normalize_occurrences(&res.stdout).expect("other occurrences parse");
                assert_eq!(
                    other_occ, ref_occ,
                    "event occurrences before internal end mismatch for args {args:?}: {name} vs {reference_name}"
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
            let ref_occ =
                normalize_occurrences(&reference.stdout).expect("reference occurrences parse");
            let other_occ = normalize_occurrences(&res.stdout).expect("other occurrences parse");
            assert_eq!(
                other_occ, ref_occ,
                "event occurrences mismatch for args {args:?}: {name} vs {reference_name}"
            );
            continue;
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
