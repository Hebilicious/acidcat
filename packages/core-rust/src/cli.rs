//! The CLI surface (spec/surfaces/cli.md): a command line made from the catalog of a target.

use std::collections::{HashMap, HashSet};
use std::io::{IsTerminal, Write};
use std::sync::Arc;
use std::time::Duration;

use crate::Provider;
use acid_cat_catalog::canonical_json;
use bytes::Bytes;
use futures::stream::StreamExt;
use serde::Serialize;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::app::{Application, CapabilityDefinition, EventDefinition};
use crate::attachments::{
    AttachmentError, AttachmentPutInput, AttachmentStore, AttachmentStream, StorePutInput,
    bytes_stream, is_attachment_schema, media_type_for_extension, sanitize_attachment_name,
};
use crate::facts_generated::{ATTACHMENT_DEFAULT_MEDIA_TYPE, ATTACHMENT_DEFAULT_NAME};
use crate::outcome::{Availability, CallFailure, Kind, Outcome};
use crate::schema::{cli_input_schema, resolve, target_catalog, without_properties};
use crate::session::{Session, SubscribeOptions};
use crate::subscription::Occurrence;

#[cfg(test)]
mod alias_cases;
#[cfg(test)]
mod filter_cases;
mod filters;
mod flagsets;
#[cfg(test)]
mod flagsets_cases;
mod generic;
mod human;
#[cfg(unix)]
mod interrupts;
mod output;
mod output_generated;
mod pages;
mod views;

use filters::{WHERE, filter_fields, filter_list, filters, input_filter_fields};
use flagsets::{
    CliFlagConfig, CliFlagSets, alias_flag_sets, check_flag_sets, flag_set_child_flag,
    flag_sets_of, input_flag_names, is_cli_attachment_schema, reconstruct_flag_sets,
    required_set_of, resolve_cli_flag_sets, target_has_cli_surface, validate_target_flag_sets,
};
use generic::{Generic, read_generic};
pub(crate) use output::filled;
use output_generated::{
    BAD_FLAG_CASE_MESSAGE, BAD_FLAG_NAME_MESSAGE, DUPLICATE_FLAG_NAME_MESSAGE,
    DUPLICATE_FLAG_SPELLING_MESSAGE, PROGRAM_FLAGS, RESERVED_FLAGS, RESUME_FLAGS,
    RESUME_PROPERTY_MESSAGE, SHARED_PREFIX_MESSAGE, STANDARD_INPUT_NOT_TEXT_MESSAGE,
    TWO_STANDARD_INPUTS_MESSAGE,
};

pub use human::{CliFormats, CliUi, OutputForm, output_form};
use human::{Formatted, aligned, output_color};
pub use output::{CliOutput, OutputDefault, OutputKind, Written, output_kind, written};
pub use pages::{PageStep, Pages, after_page, first_page, pages};
use views::{Projection, View};

pub use crate::facts_generated::exit;
use crate::facts_generated::{
    ALIASES_NOT_OBJECT_MESSAGE, ARGUMENT_FIXED_MESSAGE, ARGUMENT_KIND_MESSAGE,
    ARGUMENT_NOT_A_PROPERTY_MESSAGE, ARGUMENT_TWICE_MESSAGE, ARGUMENTS_NO_PROPERTIES_MESSAGE,
    ARGUMENTS_NOT_LIST_MESSAGE, BAD_DEFAULT_MESSAGE, BAD_NAME_MESSAGE, BAD_TARGET_MESSAGE,
    CLI_RESUME_FLAG_DESCRIPTIONS, COMMAND_PATH_MESSAGE, DEFAULT_ARGUMENTS_MESSAGE,
    DEFAULT_HAS_RESERVED_FLAG_MESSAGE, FLAG_ALIAS_ARGUMENTS_MESSAGE, FLAG_OF_DEFAULT_MESSAGE,
    INPUT_NOT_OBJECT_MESSAGE, INTERRUPT_GRACE_MS, NO_CLI_SURFACE_MESSAGE, NO_PROPERTIES_MESSAGE,
    NOT_A_PROPERTY_MESSAGE, NOT_IN_TARGET_MESSAGE, OPTIONAL_BEFORE_REQUIRED_MESSAGE,
    PREFIX_DEFAULT_ARGUMENTS_MESSAGE, REPEATED_NOT_LAST_MESSAGE, RESERVED_NAME_MESSAGE,
    SETTINGS_NOT_OBJECT_MESSAGE, UNKNOWN_MEMBER_MESSAGE,
};

/// The default time after the first interrupt at which [`cli_main`] and [`run_cli_process`] exit with code 130.
pub const INTERRUPT_GRACE: std::time::Duration =
    std::time::Duration::from_millis(INTERRUPT_GRACE_MS);

/// The name of the thread that exits the process at the end of the grace period after an interrupt. The exit at a second
/// interrupt runs on another thread.
const INTERRUPT_GRACE_THREAD: &str = "acid-cat-interrupt-grace";

fn resume_words() -> impl Iterator<Item = &'static str> {
    RESUME_FLAGS
        .iter()
        .filter_map(|flag| flag.strip_prefix("--"))
}

/// A capability or an event that an alias names: a [`CapabilityDefinition`] or an [`EventDefinition`].
pub trait Aliased {
    /// The type of a fixed input: the type of the input of the capability, or of a subscription to the event, or
    /// [`NoInput`](crate::NoInput), which an alias cannot fix.
    type Input;

    /// The member of the alias that holds the id, `capability` or `event`, and the id.
    fn alias_of(&self) -> (&'static str, &str);
}

impl<C, X, O, F> Aliased for CapabilityDefinition<C, X, O, F> {
    type Input = X;

    fn alias_of(&self) -> (&'static str, &str) {
        ("capability", &self.id)
    }
}

impl<C, X, P> Aliased for EventDefinition<C, X, P> {
    type Input = X;

    fn alias_of(&self) -> (&'static str, &str) {
        ("event", &self.id)
    }
}

/// The aliases of the command line of a target (spec/surfaces/cli.md#aliases). Give them to
/// [`App::cli_aliases`](crate::App::cli_aliases), which writes them in `options.cli` of the target.
#[derive(Clone, Debug, Default)]
pub struct CliAliases {
    aliases: Map<String, Value>,
    defaults: Vec<String>,
    problems: Vec<String>,
}

impl CliAliases {
    pub fn new() -> Self {
        Self::default()
    }

    /// An alias of a capability or an event.
    pub fn alias(mut self, name: impl Into<String>, of: &impl Aliased) -> Self {
        let (member, id) = of.alias_of();
        self.aliases.insert(name.into(), json!({ member: id }));
        self
    }

    /// An alias of a capability or an event, with a fixed input. Each property of `fixed` that serializes to `null`,
    /// such as an `Option` that is `None`, is not fixed: it stays a flag of the alias.
    ///
    /// The fixed input has the type of the input of the definition:
    ///
    /// ```compile_fail
    /// # use acid_cat_core::{Capability, cli::CliAliases};
    /// # #[derive(serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
    /// # struct Power { on: bool }
    /// let power = Capability::<()>::new("power.set", "Turn the power on or off.")
    ///     .input::<Power>()
    ///     .run(|_: Power, _| async { Ok(()) });
    /// CliAliases::new().alias_with("--on", &power, Power { onn: true });
    /// ```
    ///
    /// ```compile_fail
    /// # use acid_cat_core::{Capability, cli::CliAliases};
    /// # #[derive(serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
    /// # struct Power { on: bool }
    /// let power = Capability::<()>::new("power.set", "Turn the power on or off.")
    ///     .input::<Power>()
    ///     .run(|_: Power, _| async { Ok(()) });
    /// CliAliases::new().alias_with("--on", &power, Power { on: "yes" });
    /// ```
    ///
    /// A definition with no input takes no fixed input:
    ///
    /// ```compile_fail
    /// # use acid_cat_core::{Capability, cli::CliAliases};
    /// let ping = Capability::<()>::new("ping", "Ping.").run(|(), _| async { Ok(()) });
    /// CliAliases::new().alias_with("loud", &ping, acid_cat_core::NoInput);
    /// ```
    pub fn alias_with<Of: Aliased<Input: Serialize>>(
        mut self,
        name: impl Into<String>,
        of: &Of,
        fixed: Of::Input,
    ) -> Self {
        let name = name.into();
        let (member, id) = of.alias_of();
        match serde_json::to_value(fixed) {
            Ok(Value::Object(mut input)) => {
                input.retain(|_, value| !value.is_null());
                self.aliases
                    .insert(name, json!({ member: id, "input": input }));
            }
            _ => self.problems.push(format!(
                "the fixed input of the alias {name} must serialize to a JSON object"
            )),
        }
        self
    }

    /// An alias of a capability or an event that takes properties of the input as positional arguments, in order
    /// (spec/surfaces/cli.md#positional-arguments).
    pub fn alias_arguments<Argument: Into<String>>(
        self,
        name: impl Into<String>,
        of: &impl Aliased,
        arguments: impl IntoIterator<Item = Argument>,
    ) -> Self {
        let name = name.into();
        self.alias(name.clone(), of)
            .with_arguments(&name, arguments)
    }

    /// An alias with positional arguments as in [`CliAliases::alias_arguments`], and a fixed input as in
    /// [`CliAliases::alias_with`].
    pub fn alias_arguments_with<Of: Aliased<Input: Serialize>, Argument: Into<String>>(
        self,
        name: impl Into<String>,
        of: &Of,
        arguments: impl IntoIterator<Item = Argument>,
        fixed: Of::Input,
    ) -> Self {
        let name = name.into();
        self.alias_with(name.clone(), of, fixed)
            .with_arguments(&name, arguments)
    }

    fn with_arguments<Argument: Into<String>>(
        mut self,
        name: &str,
        arguments: impl IntoIterator<Item = Argument>,
    ) -> Self {
        let arguments: Vec<String> = arguments.into_iter().map(Into::into).collect();
        if let Some(Value::Object(alias)) = self.aliases.get_mut(name) {
            alias.insert("arguments".into(), json!(arguments));
        }
        self
    }

    /// The alias that runs when the program gets no arguments. It must be a command alias, and a target has one at most.
    pub fn alias_default(self, name: impl Into<String>, of: &impl Aliased) -> Self {
        let name = name.into();
        let mut aliases = self.alias(name.clone(), of);
        aliases.defaults.push(name);
        aliases
    }

    /// The default alias, with a fixed input as in [`CliAliases::alias_with`].
    pub fn alias_default_with<Of: Aliased<Input: Serialize>>(
        self,
        name: impl Into<String>,
        of: &Of,
        fixed: Of::Input,
    ) -> Self {
        let name = name.into();
        let mut aliases = self.alias_with(name.clone(), of, fixed);
        aliases.defaults.push(name);
        aliases
    }

    pub(crate) fn into_options(self) -> Result<Value, Vec<String>> {
        let mut options = Map::new();
        options.insert("aliases".into(), Value::Object(self.aliases));
        let mut problems = self.problems;
        match self.defaults.as_slice() {
            [] => {}
            [name] if name.starts_with("--") => {
                problems.push(format!(
                    "the default alias {name} is a flag alias. Make it a command alias"
                ));
            }
            [name] => {
                options.insert("default".into(), Value::String(name.clone()));
            }
            names => {
                problems.push(format!(
                    "the aliases {} are all default aliases. Give one at most",
                    names.join(", ")
                ));
            }
        }
        if problems.is_empty() {
            Ok(Value::Object(options))
        } else {
            Err(problems)
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AliasKind {
    Capability,
    Event,
}

impl AliasKind {
    fn catalog_member(self) -> &'static str {
        match self {
            AliasKind::Capability => "capabilities",
            AliasKind::Event => "events",
        }
    }
}

#[derive(Clone, Debug)]
struct Alias {
    name: String,
    kind: AliasKind,
    id: String,
    fixed_input: Option<Map<String, Value>>,
    arguments: Vec<String>,
}

struct Aliases {
    /// The aliases, in code point order of their names. An alias that breaks a rule is not here.
    aliases: Vec<Alias>,
    default: Option<Alias>,
    generic: Generic,
    errors: Vec<String>,
}

/// Where the command line writes, and the token that an interrupt cancels.
pub struct CliIo {
    pub stdout: Box<dyn FnMut(&str) + Send>,
    pub stderr: Box<dyn FnMut(&str) + Send>,
    /// Writes a document to standard output as it is, with no line feed after it (spec/surfaces/cli.md#documents).
    pub write: Box<dyn FnMut(&str) + Send>,
    /// Reads the bytes of standard input, up to its end. The command line calls it only for a value `-` that reads
    /// standard input (spec/surfaces/cli.md#standard-input).
    pub stdin: Box<dyn FnMut() -> std::io::Result<Vec<u8>> + Send>,
    /// Cancelled by an interrupt. It cancels the call or the subscription.
    pub cancel: CancellationToken,
}

impl CliIo {
    /// Standard output and standard error of the process. Each text of `stdout` and `stderr` is one line, written at
    /// once. `write` writes its text as it is, at once.
    pub fn standard(cancel: CancellationToken) -> Self {
        CliIo {
            stdout: Box::new(|text| {
                let mut stdout = std::io::stdout().lock();
                let _ = writeln!(stdout, "{text}");
                let _ = stdout.flush();
            }),
            stderr: Box::new(|text| {
                let mut stderr = std::io::stderr().lock();
                let _ = writeln!(stderr, "{text}");
                let _ = stderr.flush();
            }),
            write: Box::new(|text| {
                let mut stdout = std::io::stdout().lock();
                let _ = stdout.write_all(text.as_bytes());
                let _ = stdout.flush();
            }),
            stdin: Box::new(|| {
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(&mut std::io::stdin().lock(), &mut bytes)?;
                Ok(bytes)
            }),
            cancel,
        }
    }
}

pub struct CliOptions {
    pub name: String,
    pub version: String,
    /// The target that the command line serves. The default is `cli`.
    pub target: String,
    /// The text at the top of the help. The default is the description of the application, then `name`.
    pub description: Option<String>,
    /// The human form of the output: its flags, its default and its formats. With `None`, the command line writes
    /// JSON only. [`run_cli`] gives an error if the name of an output flag is not valid, is in two output flags, or is
    /// the name of another flag: `--help`, `--version`, `--cursor`, `--max-age-ms`, a flag alias, or a flag of the
    /// input of a capability or an event of the target.
    pub output: Option<CliOutput>,
    /// The form that [`OutputDefault::Auto`] gives. With `None`, [`run_cli`] gives JSON, and [`cli_main`] and
    /// [`run_cli_process`] choose with [`output_form`] from standard output and the environment.
    pub auto_form: Option<OutputForm>,
    /// Color in the human form. With `None`, [`run_cli`] writes no color, and [`cli_main`] and [`run_cli_process`]
    /// write color when standard output is a terminal and `NO_COLOR` is unset or empty.
    pub color: Option<bool>,
    /// The layout of a result, a failure and the output of `listCatalog` in the JSON form: many lines with an indent of 2, or
    /// one line. With `None`, [`run_cli`] writes one line, and [`cli_main`] and [`run_cli_process`] write many lines
    /// when standard output is a terminal.
    pub pretty: Option<bool>,
    /// The time after the first interrupt at which [`cli_main`] and [`run_cli_process`] exit with code 130, if the
    /// call or the subscription has not ended. The default is [`INTERRUPT_GRACE`].
    pub interrupt_grace: Duration,
    /// Optional attachment store for local attachment flags. Defaults to an in-memory store.
    pub attachments: Option<Arc<dyn AttachmentStore>>,
}

impl CliOptions {
    pub fn new(name: impl Into<String>, version: impl Into<String>) -> Self {
        CliOptions {
            name: name.into(),
            version: version.into(),
            target: "cli".into(),
            description: None,
            output: None,
            auto_form: None,
            color: None,
            pretty: None,
            interrupt_grace: INTERRUPT_GRACE,
            attachments: None,
        }
    }

    /// Turn on the human form of the output.
    pub fn output(mut self, output: CliOutput) -> Self {
        self.output = Some(output);
        self
    }

    /// Give the call or the subscription this time to end after an interrupt, in place of [`INTERRUPT_GRACE`].
    pub fn interrupt_grace(mut self, grace: Duration) -> Self {
        self.interrupt_grace = grace;
        self
    }
}

/// Run the command line as the main program, with the arguments of the process, and exit with its exit code. An
/// interrupt (`SIGINT`) cancels the call or the subscription. If the process has not exited
/// [`CliOptions::interrupt_grace`] after the interrupt, or at a second interrupt, it exits with code 130. A call that
/// ends after the interrupt exits with the code of its outcome.
pub async fn cli_main<C: Send + Sync + 'static>(
    app: Arc<Application<C>>,
    context: Arc<C>,
    options: CliOptions,
) -> ! {
    let args = std::env::args().skip(1).collect();
    let code = run_cli_process(app, context, options, args).await;
    std::process::exit(code)
}

/// Run the command line with arguments, on standard output and standard error. An interrupt (`SIGINT`) cancels the
/// call or the subscription. If the process has not exited [`CliOptions::interrupt_grace`] after the interrupt, or at a
/// second interrupt, it exits with code 130. When the function returns with no interrupt, it no longer listens for interrupts,
/// and an interrupt acts on the process as it did before the call. The result is the exit code.
pub async fn run_cli_process<C: Send + Sync + 'static>(
    app: Arc<Application<C>>,
    context: Arc<C>,
    mut options: CliOptions,
    args: Vec<String>,
) -> i32 {
    let is_terminal = std::io::stdout().is_terminal();
    let env = |name: &str| std::env::var(name).ok();
    options
        .auto_form
        .get_or_insert_with(|| output_form(is_terminal, env));
    options
        .color
        .get_or_insert_with(|| output_color(is_terminal, env));
    options.pretty.get_or_insert(is_terminal);
    let cancel = CancellationToken::new();
    let _listener = listen_for_interrupt(cancel.clone(), options.interrupt_grace);
    let mut io = CliIo::standard(cancel);
    match run_cli(&app, context, &options, &args, &mut io).await {
        Ok(code) => code,
        Err(problem) => {
            (io.stderr)(&problem);
            exit::INTERNAL
        }
    }
}

/// Listens for interrupts until it is dropped with no interrupt. The drop waits until the listener has stopped, so
/// that an interrupt after [`run_cli_process`] returns reaches the process as it did before the call. After an
/// interrupt, the listener stays, so that a second interrupt still exits at once.
struct InterruptListener {
    interrupted: CancellationToken,
    stop: CancellationToken,
    #[cfg(unix)]
    thread: Option<InterruptThread>,
}

/// A thread, so that a call or a subscription that blocks every thread of the runtime of the command line cannot hold
/// back an interrupt.
#[cfg(unix)]
struct InterruptThread {
    interrupts: interrupts::Interrupts,
    reader: std::os::unix::net::UnixStream,
    thread: std::thread::JoinHandle<()>,
}

impl Drop for InterruptListener {
    fn drop(&mut self) {
        #[cfg(unix)]
        let thread = self.thread.take();
        if self.interrupted.is_cancelled() {
            #[cfg(unix)]
            std::mem::forget(thread);
            return;
        }
        self.stop.cancel();
        #[cfg(unix)]
        if let Some(InterruptThread {
            interrupts,
            reader,
            thread,
        }) = thread
        {
            // A write to a socket whose reader has shut down raises `SIGPIPE`, so the interrupts stop first.
            drop(interrupts);
            let _ = reader.shutdown(std::net::Shutdown::Read);
            let _ = thread.join();
        }
    }
}

#[cfg(unix)]
fn interrupt_thread(cancel: CancellationToken, grace: Duration) -> Option<InterruptThread> {
    use std::io::Read;
    let (mut reader, writer) = std::os::unix::net::UnixStream::pair().ok()?;
    let stop = reader.try_clone().ok()?;
    let interrupts = interrupts::Interrupts::start(writer).ok()?;
    let thread = std::thread::Builder::new()
        .name("acid-cat-interrupts".to_owned())
        .spawn(move || {
            let mut interrupt = [0];
            if !matches!(reader.read(&mut interrupt), Ok(1)) {
                return;
            }
            cancel.cancel();
            if !a_second_interrupt_came_during_the_cancellation(&mut reader) {
                start_grace_period(grace);
                if !matches!(reader.read(&mut interrupt), Ok(1)) {
                    return;
                }
            }
            std::process::exit(exit::CANCELLED);
        })
        .ok()?;
    Some(InterruptThread {
        interrupts,
        reader: stop,
        thread,
    })
}

#[cfg(unix)]
fn a_second_interrupt_came_during_the_cancellation(
    reader: &mut std::os::unix::net::UnixStream,
) -> bool {
    use std::io::Read;
    let came = reader
        .set_nonblocking(true)
        .and_then(|()| reader.read(&mut [0]))
        .is_ok_and(|read| read == 1);
    let _ = reader.set_nonblocking(false);
    came
}

fn listen_for_interrupt(cancel: CancellationToken, grace: Duration) -> InterruptListener {
    let stop = CancellationToken::new();
    #[cfg(unix)]
    if let Some(thread) = interrupt_thread(cancel.clone(), grace) {
        return InterruptListener {
            interrupted: cancel,
            stop,
            thread: Some(thread),
        };
    }
    // `ctrl_c` puts its handler in place when it is first polled. Poll it once here, so that it is in place now.
    let mut interrupt = Box::pin(tokio::signal::ctrl_c());
    let waker = futures::task::noop_waker();
    let _ = interrupt
        .as_mut()
        .poll(&mut std::task::Context::from_waker(&waker));
    let interrupted = cancel.clone();
    tokio::spawn(stop.clone().run_until_cancelled_owned(async move {
        if interrupt.await.is_ok() {
            cancel.cancel();
            start_grace_period(grace);
            if tokio::signal::ctrl_c().await.is_ok() {
                std::process::exit(exit::CANCELLED);
            }
        }
    }));
    InterruptListener {
        interrupted,
        stop,
        #[cfg(unix)]
        thread: None,
    }
}

fn start_grace_period(grace: Duration) {
    // A thread, not a task: the runtime drops its tasks when it shuts down, and a capability can block the threads
    // of the runtime. Its name tells a test which of the two exits ran.
    let _ = std::thread::Builder::new()
        .name(INTERRUPT_GRACE_THREAD.to_owned())
        .spawn(move || {
            std::thread::sleep(grace);
            std::process::exit(exit::CANCELLED);
        });
}

struct UsageError {
    message: String,
    code: i32,
}

fn usage_error(message: impl Into<String>, code: i32) -> UsageError {
    UsageError {
        message: message.into(),
        code,
    }
}

/// Run the command line with arguments. The result is the exit code (spec/surfaces/cli.md#outcomes), or the message
/// of a rule of the CLI surface that the target or the options break.
pub async fn run_cli<C: Send + Sync + 'static>(
    app: &Arc<Application<C>>,
    context: Arc<C>,
    options: &CliOptions,
    args: &[String],
    io: &mut CliIo,
) -> Result<i32, String> {
    let catalog = app.target_catalog(&options.target);
    let session = match &options.attachments {
        Some(store) => {
            Session::with_attachments(app, &options.target, context, store.clone(), None)
        }
        None => Session::open(app, &options.target, context),
    };
    let provider: &dyn Provider = &session;
    let ids_of = |member: &str| -> Vec<String> {
        catalog
            .get(member)
            .and_then(Value::as_object)
            .map(|entries| entries.keys().cloned().collect())
            .unwrap_or_default()
    };
    let capability_ids = ids_of("capabilities");
    let event_ids = ids_of("events");
    let types = catalog
        .get("$defs")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let commands: Vec<(String, Vec<String>)> = capability_ids
        .iter()
        .map(|id| (id.clone(), id.split('.').map(str::to_owned).collect()))
        .collect();
    let paths: Vec<Vec<String>> = commands.iter().map(|(_, path)| path.clone()).collect();
    for (_, path) in &commands {
        if let Some((_, longer)) = commands
            .iter()
            .find(|(_, other)| other.len() > path.len() && other.starts_with(path))
        {
            return Err(filled(
                SHARED_PREFIX_MESSAGE,
                &[("command", &path.join(" ")), ("longer", &longer.join(" "))],
            ));
        }
    }
    let flag_errors = check_cli_flags(app.catalog(), &options.target);
    if !flag_errors.is_empty() {
        return Err(flag_errors.join("\n"));
    }
    let flag_case = flag_case_of(&catalog, &options.target);
    let Aliases {
        aliases,
        default: default_alias,
        generic,
        errors: alias_errors,
    } = cli_aliases(&catalog, &options.target);
    if !alias_errors.is_empty() {
        return Err(alias_errors.join("\n"));
    }
    let no_formats = CliFormats::new();
    let formats = options
        .output
        .as_ref()
        .map_or(&no_formats, |output| &output.formats);
    let mut failure_tags: Vec<String> = Vec::new();
    for id in &capability_ids {
        if let Some(failures) = catalog
            .pointer(&format!("/capabilities/{id}/failures"))
            .and_then(Value::as_object)
        {
            for tag in failures.keys() {
                if !failure_tags.contains(tag) {
                    failure_tags.push(tag.clone());
                }
            }
        }
    }
    let format_errors =
        formats.problems(&options.target, &capability_ids, &event_ids, &failure_tags);
    if !format_errors.is_empty() {
        return Err(format_errors.join("\n"));
    }
    if let Some(output) = &options.output {
        let output_errors =
            output.problems(&taken_flags(&catalog, &options.target, &aliases, flag_case));
        if !output_errors.is_empty() {
            return Err(output_errors.join("\n"));
        }
    }

    let capability = |id: &str| {
        catalog
            .get("capabilities")
            .and_then(|capabilities| capabilities.get(id))
            .cloned()
            .unwrap_or_else(|| json!({}))
    };
    let schema_of = |entry: &Value| {
        entry
            .get("input")
            .map(|input| cli_input_schema(input, &types))
    };
    let cmd_flag_sets = |id: &str| flag_sets_of(&catalog, &options.target, id);
    let alias_flag_sets_of = |alias: &Alias| alias_flag_sets(&catalog, &options.target, alias);
    let usage_of = |id: &str| {
        let sets = cmd_flag_sets(id);
        usage(
            &options.name,
            id,
            schema_of(&capability(id)).as_ref(),
            CliFlagConfig::new(flag_case, sets.as_ref()),
            &generic.invocation(&aliases, AliasKind::Capability, id),
        )
    };
    let alias_usage_of = |alias: &Alias| {
        let sets = alias_flag_sets_of(alias);
        alias_usage(
            &options.name,
            alias,
            alias_input(&catalog, alias).as_ref(),
            CliFlagConfig::new(flag_case, sets.as_ref()),
        )
    };
    let alias_synopsis_of = |alias: &Alias| {
        let sets = alias_flag_sets_of(alias);
        alias_synopsis(
            &options.name,
            alias,
            alias_input(&catalog, alias).as_ref(),
            CliFlagConfig::new(flag_case, sets.as_ref()),
        )
    };
    let alias_usages = |kind: AliasKind, id: &str| -> Vec<String> {
        aliases
            .iter()
            .filter(|alias| alias.kind == kind && alias.id == id)
            .map(alias_usage_of)
            .collect()
    };
    let command_value_flags = |prefix: &[String]| -> Vec<String> {
        let without_views = |flags: Vec<String>, has_views: bool| -> Vec<String> {
            if has_views {
                flags
                    .into_iter()
                    .filter(|flag| flag != "--json" && flag != "--view")
                    .collect()
            } else {
                flags
            }
        };
        let Some(first) = prefix.first().map(String::as_str) else {
            return Vec::new();
        };
        if is_generic(first, &generic.call) || is_generic(first, &generic.list) {
            return Vec::new();
        }
        if is_generic(first, &generic.watch) {
            let Some(id) = prefix.get(1) else {
                return Vec::new();
            };
            let schema = catalog
                .pointer(&format!("/events/{id}"))
                .and_then(schema_of)
                .unwrap_or_else(|| json!({ "type": "object" }));
            return value_flags(AliasKind::Event, &schema, CliFlagConfig::plain(flag_case));
        }
        if let Some((id, _)) = commands
            .iter()
            .filter(|(_, path)| {
                path.len() <= prefix.len() && path.iter().zip(prefix).all(|(word, arg)| word == arg)
            })
            .max_by_key(|(_, path)| path.len())
        {
            let entry = capability(id);
            let schema = schema_of(&entry).unwrap_or_else(|| json!({ "type": "object" }));
            let sets = cmd_flag_sets(id);
            return without_views(
                value_flags(
                    AliasKind::Capability,
                    &schema,
                    CliFlagConfig::new(flag_case, sets.as_ref()),
                ),
                entry.get("views").is_some(),
            );
        }
        let alias = match alias_of_args(prefix, &aliases, &paths) {
            AliasOfArgs::Alias { alias, .. } => Some(alias),
            _ => default_alias.as_ref().filter(|_| {
                first.starts_with("--")
                    && !PROGRAM_FLAGS.contains(&first)
                    && !aliases.iter().any(|entry| entry.name == first)
            }),
        };
        if let Some(alias) = alias {
            let schema = alias_input(&catalog, alias).unwrap_or_else(no_flags);
            let has_views =
                alias.kind == AliasKind::Capability && capability(&alias.id).get("views").is_some();
            let sets = alias_flag_sets_of(alias);
            return without_views(
                value_flags(
                    alias.kind,
                    &schema,
                    CliFlagConfig::new(flag_case, sets.as_ref()),
                ),
                has_views,
            );
        }
        Vec::new()
    };
    let result: Result<i32, UsageError> = async {
        let (form, args, explicit_json) = match &options.output {
            None => (
                OutputForm::Json,
                output::program_arguments(args).to_vec(),
                false,
            ),
            Some(output) => output
                .decide_with(
                    args,
                    || options.auto_form.unwrap_or_default(),
                    command_value_flags,
                )
                .map_err(|(code, message)| usage_error(message, code))?,
        };
        let printer = Printer {
            form,
            catalog: &catalog,
            preferred_views: &catalog["targets"][&options.target]["options"]["cli"]["preferredViews"],
            explicit_json,
            types: &types,
            formats,
            ui: CliUi::new(options.color.unwrap_or(false)),
            pretty: options.pretty.unwrap_or(false),
        };
        let printer = &printer;
        let args = args_with_default_alias(&args, default_alias.as_ref(), &aliases);
        let args = args.as_slice();
        let first = args.first().map(String::as_str);
        match first {
            None | Some("--help" | "-h") => {
                let description = options
                    .description
                    .clone()
                    .or_else(|| app.description().map(str::to_owned))
                    .unwrap_or_else(|| options.name.clone());
                let mut lines = vec![
                    description,
                    String::new(),
                    format!("Usage: {} <command> [flags]", options.name),
                    String::new(),
                    "Commands:".into(),
                ];
                lines.extend(
                    commands
                        .iter()
                        .map(|(_, path)| format!("  {}", path.join(" "))),
                );
                let generic_lines = generic.help_lines(!event_ids.is_empty());
                if !generic_lines.is_empty() {
                    lines.push(String::new());
                    lines.push("Generic commands:".into());
                    lines.extend(generic_lines);
                }
                if !aliases.is_empty() {
                    lines.push(String::new());
                    lines.push("Aliases:".into());
                    lines.extend(aliases.iter().map(|alias| {
                        let synopsis = alias_synopsis_of(alias);
                        format!("  {}", &synopsis[options.name.len() + 1..])
                    }));
                }
                let output_lines = options
                    .output
                    .as_ref()
                    .map(CliOutput::help_lines)
                    .unwrap_or_default();
                if !output_lines.is_empty() {
                    lines.push(String::new());
                    lines.push("Output:".into());
                    lines.extend(output_lines.iter().map(|line| format!("  {line}")));
                }
                (io.stdout)(&lines.join("\n"));
                Ok(exit::VALUE)
            }
            Some("--version" | "-v") => {
                (io.stdout)(&options.version);
                Ok(exit::VALUE)
            }
            Some(first) if is_generic(first, &generic.list) => {
                let availability = match provider.capabilities(&io.cancel).await {
                    Ok(_) if io.cancel.is_cancelled() => {
                        return Ok(printer.call_failure(io, &CallFailure::cancelled()));
                    }
                    Ok(availability) => availability,
                    Err(failure) => return Ok(printer.call_failure(io, &failure)),
                };
                let mut entries = Vec::new();
                let mut capability_rows = Vec::new();
                let mut event_rows = Vec::new();
                for id in &capability_ids {
                    let available = availability_of(&availability, id);
                    let entry = capability(id);
                    let description = entry
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    capability_rows.push([
                        id.replace('.', " "),
                        match &available {
                            Availability::Available => description.to_owned(),
                            Availability::Unavailable { reason } => {
                                format!("{description} (unavailable: {reason})")
                            }
                        },
                    ]);
                    let mut item = Map::new();
                    item.insert("kind".into(), json!("capability"));
                    item.insert("id".into(), json!(id));
                    item.insert(
                        "description".into(),
                        entry.get("description").cloned().unwrap_or(Value::Null),
                    );
                    item.extend(available.members());
                    item.insert("usage".into(), json!(usage_of(id)));
                    if let OutputKind::Document(media_type) = printer.output_kind(id) {
                        item.insert("mediaType".into(), json!(media_type));
                    }
                    if let Some(views) = entry.get("views") {
                        item.insert("views".into(), views.clone());
                        if let Some(names) = printer.preferred_views.get(id) {
                            item.insert("preferredViews".into(), names.clone());
                        }
                    }
                    let usages = alias_usages(AliasKind::Capability, id);
                    if !usages.is_empty() {
                        item.insert("aliases".into(), json!(usages));
                    }
                    entries.push(Value::Object(item));
                }
                for id in &event_ids {
                    let event = catalog
                        .get("events")
                        .and_then(|events| events.get(id.as_str()))
                        .cloned()
                        .unwrap_or_default();
                    event_rows.push([
                        generic.invocation(&aliases, AliasKind::Event, id),
                        event
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_owned(),
                    ]);
                    let mut item = Map::new();
                    item.insert("kind".into(), json!("event"));
                    item.insert("id".into(), json!(id));
                    item.insert(
                        "description".into(),
                        event.get("description").cloned().unwrap_or(Value::Null),
                    );
                    let usages = alias_usages(AliasKind::Event, id);
                    let usage = match &generic.watch {
                        Some(name) => json!(event_usage(
                            &options.name,
                            name,
                            id,
                            schema_of(&event).as_ref(),
                            flag_case
                        )),
                        None => json!(usages.first()),
                    };
                    item.insert("usage".into(), usage);
                    if !usages.is_empty() {
                        item.insert("aliases".into(), json!(usages));
                    }
                    entries.push(Value::Object(item));
                }
                if printer.form == OutputForm::Human {
                    (io.stdout)(&human_list(&capability_rows, &event_rows));
                } else {
                    (io.stdout)(&printer.json(&entries));
                }
                Ok(exit::VALUE)
            }
            Some(first) if is_generic(first, &generic.call) => {
                let id = args.get(1).ok_or_else(|| {
                    usage_error("Give the id of a capability.", exit::INVALID_INPUT)
                })?;
                // The call failures of the id come before invalid-input (spec/invocation.md#call-failures).
                if !capability_ids.contains(id) {
                    let failure = CallFailure::new(
                        Kind::UnknownCapability,
                        format!("There is no capability {id}."),
                    );
                    return Ok(printer.call_failure(io, &failure));
                }
                let (view, inputs) = printer.view_args(id, &args[2..], &[])?;
                let text = json_text(inputs.first(), io)?;
                let Ok(input) = serde_json::from_str::<Value>(&text) else {
                    // Text that is not JSON is invalid input, but cancelled and unavailable come first.
                    let failure = if io.cancel.is_cancelled() {
                        CallFailure::cancelled()
                    } else {
                        invalid_json(provider, id, &io.cancel).await
                    };
                    return Ok(printer.call_failure(io, &failure));
                };
                let outcome = invoke_pages(provider, &catalog, id, input, &io.cancel).await;
                Ok(printer.outcome(io, id, &outcome, view))
            }
            Some(first) if is_generic(first, &generic.watch) => {
                watch(
                    &session,
                    provider,
                    printer,
                    &catalog,
                    &types,
                    &options.name,
                    first,
                    &args[1..],
                    io,
                    flag_case,
                )
                .await
            }
            Some(_)
                if let AliasOfArgs::UnknownCommand(unknown) =
                    alias_of_args(args, &aliases, &paths) =>
            {
                Err(usage_error(
                    format!("There is no command {}.", unknown.join(" ")),
                    exit::UNKNOWN_CAPABILITY,
                ))
            }
            Some(_)
                if let AliasOfArgs::Alias { alias, words } =
                    alias_of_args(args, &aliases, &paths) =>
            {
                run_alias(
                    &session,
                    provider,
                    printer,
                    &catalog,
                    &options.target,
                    alias,
                    &options.name,
                    &args[words..],
                    io,
                    flag_case,
                )
                .await
            }
            Some(_) => {
                let found = commands
                    .iter()
                    .filter(|(_, path)| {
                        path.len() <= args.len()
                            && path.iter().zip(args).all(|(word, arg)| word == arg)
                    })
                    .max_by_key(|(_, path)| path.len());
                let Some((id, path)) = found else {
                    let shared = (1..=args.len()).rev().find_map(|length| {
                        let (prefix, rest) = args.split_at(length);
                        command_list(
                            prefix,
                            commands.iter().map(|(id, path)| (path, usage_of(id))),
                        )
                        .map(|list| (list, rest))
                    });
                    return match shared {
                        Some((list, rest)) if is_help(rest) => {
                            (io.stdout)(&list);
                            Ok(exit::VALUE)
                        }
                        Some((list, _)) => Err(usage_error(list, exit::UNKNOWN_CAPABILITY)),
                        None => {
                            let words: Vec<&str> = args
                                .iter()
                                .map(String::as_str)
                                .filter(|arg| !arg.starts_with('-'))
                                .collect();
                            Err(usage_error(
                                format!("There is no command {}.", words.join(" ")),
                                exit::UNKNOWN_CAPABILITY,
                            ))
                        }
                    };
                };
                let entry = capability(id);
                let cap_schema = schema_of(&entry);
                let cap_flag_sets = cmd_flag_sets(id);
                let cfg = CliFlagConfig::new(flag_case, cap_flag_sets.as_ref());
                let flags = &args[path.len()..];
                if is_help(flags) {
                    (io.stdout)(&help(
                        &synopsis(
                            &options.name,
                            id,
                            cap_schema.as_ref(),
                            cfg,
                            &generic.invocation(&aliases, AliasKind::Capability, id),
                        ),
                        description_of(&entry),
                        cap_schema.as_ref(),
                        false,
                        &[],
                        cfg,
                    ));
                    return Ok(exit::VALUE);
                }
                let schema = cap_schema.unwrap_or_else(|| json!({ "type": "object" }));
                let cap_value_flags: Vec<String> = value_flags(AliasKind::Capability, &schema, cfg)
                    .into_iter()
                    .filter(|flag| {
                        entry.get("views").is_none() || (flag != "--json" && flag != "--view")
                    })
                    .collect();
                let (view, flags) = printer.view_args(id, flags, &cap_value_flags)?;
                let flags = normalize_flag_args(&flags, &schema, false, cfg)?;
                let input = parse_flags(&flags, &schema, cfg, io, &session, Some(id)).await?;
                let outcome =
                    invoke_pages(provider, &catalog, id, Value::Object(input), &io.cancel).await;
                Ok(printer.outcome(io, id, &outcome, view))
            }
        }
    }
    .await;
    session.close();
    session.close_attachments().await;
    Ok(result.unwrap_or_else(|error| {
        (io.stderr)(&error.message);
        error.code
    }))
}

async fn invoke_pages(
    provider: &dyn Provider,
    catalog: &Value,
    id: &str,
    input: Value,
    cancel: &CancellationToken,
) -> Outcome {
    let empty = Map::new();
    let types = catalog["$defs"].as_object().unwrap_or(&empty);
    let capability = &catalog["capabilities"][id];
    let Some(pages) = pages(capability.get("input"), capability.get("output"), types) else {
        return provider.invoke(id, input, cancel).await;
    };
    let mut request = first_page(pages, &input);
    let mut gathered = Vec::new();
    let mut negative = false;
    loop {
        let outcome = provider.invoke(id, request, cancel).await;
        negative |= outcome.is_negative();
        let page = match outcome {
            Outcome::Value(page) | Outcome::Negative(page) => page,
            other => return other,
        };
        match after_page(pages, &input, gathered, page) {
            PageStep::Last(value) => return Outcome::reported(value, negative),
            PageStep::Next {
                input: next,
                gathered: items,
            } => {
                request = next;
                gathered = items;
            }
        }
    }
}

/// What the value `-` of the flag of a property reads from standard input (spec/surfaces/cli.md#standard-input).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StandardInput {
    /// The value `-` is the text `-`.
    None,
    /// The value is the text of standard input, as it is.
    Document,
    /// The value is the JSON text of standard input.
    Json,
}

pub fn standard_input(property: &Value, definitions: &Map<String, Value>) -> StandardInput {
    let resolved = resolve(property, definitions);
    let takes_no_text = is_string_enum(resolved).is_some()
        || matches!(
            resolved.get("type").and_then(Value::as_str),
            Some("boolean" | "integer" | "number")
        )
        || repeated_items(resolved, definitions).is_some();
    if takes_no_text {
        StandardInput::None
    } else if resolved.get("type") != Some(&json!("string")) {
        StandardInput::Json
    } else if matches!(
        output_kind(Some(property), definitions),
        OutputKind::Document(_)
    ) {
        StandardInput::Document
    } else {
        StandardInput::None
    }
}

const FROM_STANDARD_INPUT: &str = "-";

fn standard_input_text(io: &mut CliIo) -> Result<String, UsageError> {
    let not_text = || usage_error(STANDARD_INPUT_NOT_TEXT_MESSAGE, exit::INVALID_INPUT);
    let bytes = (io.stdin)().map_err(|_| not_text())?;
    String::from_utf8(bytes).map_err(|_| not_text())
}

fn json_text(given: Option<&String>, io: &mut CliIo) -> Result<String, UsageError> {
    match given.map(String::as_str) {
        None => Ok("{}".to_owned()),
        Some(FROM_STANDARD_INPUT) => standard_input_text(io),
        Some(text) => Ok(text.to_owned()),
    }
}

fn availability_of(served: &[(String, Availability)], id: &str) -> Availability {
    served.iter().find(|(each, _)| each == id).map_or_else(
        || Availability::unavailable(crate::facts_generated::MISSING_CAPABILITY_MESSAGE),
        |(_, availability)| availability.clone(),
    )
}

async fn invalid_json(
    provider: &dyn Provider,
    id: &str,
    cancel: &CancellationToken,
) -> CallFailure {
    match provider.capabilities(cancel).await {
        Err(failure) => failure,
        Ok(served) => match availability_of(&served, id) {
            Availability::Unavailable { reason } => CallFailure::new(Kind::Unavailable, reason),
            Availability::Available => {
                CallFailure::new(Kind::InvalidInput, "The input is not JSON.")
            }
        },
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_alias<C: Send + Sync + 'static>(
    session: &Session<C>,
    provider: &dyn Provider,
    printer: &Printer<'_>,
    catalog: &Value,
    target: &str,
    alias: &Alias,
    program: &str,
    args: &[String],
    io: &mut CliIo,
    flag_case: FlagCase,
) -> Result<i32, UsageError> {
    let entry = catalog
        .get(alias.kind.catalog_member())
        .and_then(|entries| entries.get(alias.id.as_str()))
        .cloned()
        .unwrap_or_default();
    let schema = alias_input(catalog, alias);
    let flag_sets = alias_flag_sets(catalog, target, alias);
    let cfg = CliFlagConfig::new(flag_case, flag_sets.as_ref());
    if is_help(args) {
        let synopsis = alias_synopsis(program, alias, schema.as_ref(), cfg);
        (io.stdout)(&help(
            &synopsis,
            description_of(&entry),
            schema.as_ref(),
            alias.kind == AliasKind::Event,
            &alias.arguments,
            cfg,
        ));
        return Ok(exit::VALUE);
    }
    let schema = schema.unwrap_or_else(no_flags);
    let is_event = alias.kind == AliasKind::Event;
    let alias_value_flags: Vec<String> = value_flags(alias.kind, &schema, cfg)
        .into_iter()
        .filter(|flag| {
            is_event || entry.get("views").is_none() || (flag != "--json" && flag != "--view")
        })
        .collect();
    let (view, inputs) = printer.view_args(&alias.id, args, &alias_value_flags)?;
    let inputs = normalize_flag_args(&inputs, &schema, is_event, cfg)?;
    let args = flags_and_values(alias.kind, &alias.arguments, &schema, cfg, &inputs)?;
    let Resume {
        flags: args,
        cursor,
        max_age_ms,
    } = if is_event {
        resume_flags(&args)?
    } else {
        Resume {
            flags: args,
            cursor: None,
            max_age_ms: None,
        }
    };
    let input = if schema.get("properties").is_some() {
        let mut input = alias.fixed_input.clone().unwrap_or_default();
        let capability_id = (!is_event).then_some(alias.id.as_str());
        input.extend(parse_flags(&args, &schema, cfg, io, session, capability_id).await?);
        Value::Object(input)
    } else {
        if let Some(extra) = args.get(1) {
            return Err(usage_error(
                format!("Unexpected argument {extra}."),
                exit::INVALID_INPUT,
            ));
        }
        let Ok(input) = serde_json::from_str::<Value>(&json_text(args.first(), io)?) else {
            // Text that is not JSON is invalid input. For a call, cancelled and unavailable come first
            // (spec/invocation.md#call-failures).
            let failure = if is_event {
                CallFailure::new(Kind::InvalidInput, "The input is not JSON.")
            } else if io.cancel.is_cancelled() {
                CallFailure::cancelled()
            } else {
                invalid_json(provider, &alias.id, &io.cancel).await
            };
            return Ok(printer.call_failure(io, &failure));
        };
        input
    };
    match alias.kind {
        AliasKind::Capability => {
            let outcome = invoke_pages(provider, catalog, &alias.id, input, &io.cancel).await;
            Ok(printer.outcome(io, &alias.id, &outcome, view))
        }
        AliasKind::Event => {
            Ok(follow(provider, printer, &alias.id, input, cursor, max_age_ms, io).await)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn watch<C: Send + Sync + 'static>(
    session: &Session<C>,
    provider: &dyn Provider,
    printer: &Printer<'_>,
    catalog: &Value,
    types: &Map<String, Value>,
    program: &str,
    name: &str,
    args: &[String],
    io: &mut CliIo,
    flag_case: FlagCase,
) -> Result<i32, UsageError> {
    let Some((id, args)) = args.split_first() else {
        return Err(usage_error("Give the id of an event.", exit::INVALID_INPUT));
    };
    let Some(event) = catalog
        .get("events")
        .and_then(|events| events.get(id.as_str()))
    else {
        return Ok(follow(provider, printer, id, json!({}), None, None, io).await);
    };
    let event_schema = event
        .get("input")
        .map(|input| cli_input_schema(input, types));
    let cfg = CliFlagConfig::plain(flag_case);
    if is_help(args) {
        let synopsis = event_synopsis(program, name, id, event_schema.as_ref(), flag_case);
        (io.stdout)(&help(
            &synopsis,
            description_of(event),
            event_schema.as_ref(),
            true,
            &[],
            cfg,
        ));
        return Ok(exit::VALUE);
    }
    let schema =
        event_schema.unwrap_or_else(|| cli_input_schema(&json!({ "type": "object" }), types));
    let args = normalize_flag_args(args, &schema, true, cfg)?;
    let Resume {
        flags,
        cursor,
        max_age_ms,
    } = resume_flags(&flags_and_values(
        AliasKind::Event,
        &[],
        &schema,
        cfg,
        &args,
    )?)?;
    let input = if schema.get("properties").is_some() {
        Value::Object(parse_flags(&flags, &schema, cfg, io, session, None).await?)
    } else {
        if let Some(extra) = flags.get(1) {
            return Err(usage_error(
                format!("Unexpected argument {extra}."),
                exit::INVALID_INPUT,
            ));
        }
        let Ok(parsed) = serde_json::from_str(&json_text(flags.first(), io)?) else {
            return Ok(printer.call_failure(
                io,
                &CallFailure::new(Kind::InvalidInput, "The input is not JSON."),
            ));
        };
        parsed
    };
    Ok(follow(provider, printer, id, input, cursor, max_age_ms, io).await)
}

async fn follow(
    provider: &dyn Provider,
    printer: &Printer<'_>,
    id: &str,
    input: Value,
    cursor: Option<String>,
    max_age_ms: Option<f64>,
    io: &mut CliIo,
) -> i32 {
    let options = SubscribeOptions {
        cursor,
        max_age_ms,
        cancel: io.cancel.clone(),
    };
    let mut occurrences = match provider.subscribe(id, input, options).await {
        Ok(watching) => watching,
        Err(_) if io.cancel.is_cancelled() => return exit::CANCELLED,
        Err(failure) => return printer.call_failure(io, &failure),
    };
    loop {
        let next = occurrences.next().await;
        match next {
            None if io.cancel.is_cancelled() => {
                drop(occurrences);
                return exit::CANCELLED;
            }
            None => return exit::VALUE,
            Some(Err(failure)) => {
                printer.call_failure(io, &failure);
                return exit::INTERNAL;
            }
            Some(Ok(occurrence)) => printer.occurrence(io, &occurrence),
        }
    }
}

pub(crate) fn value_exit_code(outcome: &Outcome) -> i32 {
    if outcome.is_negative() {
        exit::FAILURE
    } else {
        exit::VALUE
    }
}

struct Printer<'a> {
    form: OutputForm,
    catalog: &'a Value,
    preferred_views: &'a Value,
    explicit_json: bool,
    types: &'a Map<String, Value>,
    formats: &'a CliFormats,
    ui: CliUi,
    pretty: bool,
}

impl Printer<'_> {
    fn json(&self, value: &impl serde::Serialize) -> String {
        if self.pretty {
            serde_json::to_string_pretty(value).unwrap_or_default()
        } else {
            serde_json::to_string(value).unwrap_or_default()
        }
    }

    fn human(&self, io: &mut CliIo, of: Formatted, id: &str, value: &Value) {
        let text = self.formats.render(of, id, value, &self.ui);
        if !text.is_empty() {
            (io.stdout)(&text);
        }
    }

    fn output_kind(&self, id: &str) -> OutputKind {
        output_kind(self.catalog["capabilities"][id].get("output"), self.types)
    }

    fn outcome(&self, io: &mut CliIo, id: &str, outcome: &Outcome, view: View<'_>) -> i32 {
        match outcome {
            Outcome::Value(value) | Outcome::Negative(value) => match view.project(value) {
                Ok(Some(projection)) => {
                    match projection {
                        Projection::Text(text) => (io.write)(text),
                        Projection::Json(value) => (io.stdout)(&self.json(value)),
                    }
                    return value_exit_code(outcome);
                }
                Ok(None) => {}
                Err(failure) => return self.call_failure(io, &failure),
            },
            Outcome::Failure(error) if !matches!(view, View::Standard) => {
                if matches!(view, View::Json) {
                    (io.stdout)(&self.json(error));
                } else {
                    (io.stderr)(&self.json(error));
                }
                return exit::FAILURE;
            }
            _ => {}
        }
        match (outcome, self.form) {
            (Outcome::Value(value) | Outcome::Negative(value), form) => {
                match (written(outcome, &self.output_kind(id)), value, form) {
                    (Written::Nothing, _, _) | (_, Value::Null, OutputForm::Human) => {}
                    (Written::Document, Value::String(text), _) => (io.write)(text),
                    (_, _, OutputForm::Human) => self.human(io, Formatted::Value, id, value),
                    (_, _, OutputForm::Json) => (io.stdout)(&self.json(value)),
                }
                value_exit_code(outcome)
            }
            (Outcome::Failure(error), OutputForm::Human) => {
                self.human(io, Formatted::Failure, id, error);
                exit::FAILURE
            }
            (Outcome::Failure(error), OutputForm::Json) => {
                (io.stdout)(&self.json(error));
                exit::FAILURE
            }
            (Outcome::CallFailure(failure), _) => self.call_failure(io, failure),
        }
    }

    fn call_failure(&self, io: &mut CliIo, failure: &CallFailure) -> i32 {
        match self.form {
            OutputForm::Human => (io.stderr)(&format!(
                "{} ({}): {}",
                self.ui.error("error"),
                failure.kind.as_str(),
                failure.message
            )),
            OutputForm::Json => (io.stderr)(&failure.to_json().to_string()),
        }
        match failure.kind {
            Kind::UnknownCapability => exit::UNKNOWN_CAPABILITY,
            Kind::InvalidInput => exit::INVALID_INPUT,
            Kind::Unavailable => exit::UNAVAILABLE,
            Kind::Internal => exit::INTERNAL,
            Kind::Unauthenticated => exit::UNAUTHENTICATED,
            Kind::Forbidden => exit::FORBIDDEN,
            Kind::RateLimited => exit::RATE_LIMITED,
            Kind::Cancelled => exit::CANCELLED,
        }
    }

    fn occurrence(&self, io: &mut CliIo, occurrence: &Occurrence) {
        match self.form {
            OutputForm::Human => {
                if occurrence.truncated {
                    (io.stdout)("(some occurrences were lost)");
                }
                self.human(io, Formatted::Payload, &occurrence.name, &occurrence.data);
            }
            OutputForm::Json => (io.stdout)(&occurrence.to_json().to_string()),
        }
    }
}

fn human_list(capabilities: &[[String; 2]], events: &[[String; 2]]) -> String {
    let section = |title: &str, rows: &[[String; 2]]| {
        let rows: Vec<[&str; 2]> = rows
            .iter()
            .map(|[first, second]| [first.as_str(), second.as_str()])
            .collect();
        let rows: Vec<&[&str]> = rows.iter().map(|row| row.as_slice()).collect();
        std::iter::once(title.to_owned())
            .chain(aligned(&rows).into_iter().map(|line| format!("  {line}")))
            .collect::<Vec<_>>()
    };
    let mut lines = section("Capabilities", capabilities);
    if !events.is_empty() {
        lines.extend(section("Events", events));
    }
    lines.join("\n")
}

fn taken_flags(
    catalog: &Value,
    target: &str,
    aliases: &[Alias],
    flag_case: FlagCase,
) -> Vec<(String, String)> {
    let mut taken: Vec<(String, String)> = Vec::new();
    let mut take = |name: String, what: String| {
        if !taken.iter().any(|(each, _)| *each == name) {
            taken.push((name, what));
        }
    };
    for (name, what) in RESERVED_FLAGS {
        take(name.to_owned(), what.to_owned());
    }
    for alias in aliases.iter().filter(|alias| alias.name.starts_with("--")) {
        take(alias.name.clone(), format!("the flag alias {}", alias.name));
    }
    let types = object_at(catalog, "$defs");
    for (member, kind) in [("capabilities", "capability"), ("events", "event")] {
        let entries = catalog
            .get(member)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        for (id, entry) in entries {
            let Some(input) = entry.get("input") else {
                continue;
            };
            let schema = cli_input_schema(input, types);
            let sets = (kind == "capability")
                .then(|| flag_sets_of(catalog, target, &id))
                .flatten();
            for flag in input_flag_names(&schema, CliFlagConfig::new(flag_case, sets.as_ref())) {
                take(format!("--{flag}"), format!("a flag of the {kind} {id}"));
            }
        }
    }
    taken
}

fn split_flag(arg: &str) -> Option<(&str, Option<&str>)> {
    let flag = arg.strip_prefix("--")?;
    Some(match flag.split_once('=') {
        Some((name, value)) => (name, Some(value)),
        None => (flag, None),
    })
}

struct Resume {
    flags: Vec<String>,
    cursor: Option<String>,
    max_age_ms: Option<f64>,
}

fn resume_flags(args: &[String]) -> Result<Resume, UsageError> {
    let mut flags = Vec::new();
    let mut cursor = None;
    let mut max_age_ms = None;
    let mut remaining = args.iter();
    while let Some(arg) = remaining.next() {
        let Some((name, inline)) =
            split_flag(arg).filter(|(name, _)| resume_words().any(|word| word == *name))
        else {
            flags.push(arg.clone());
            continue;
        };
        let text = inline
            .map(str::to_owned)
            .or_else(|| remaining.next().cloned())
            .ok_or_else(|| {
                usage_error(
                    format!("The flag --{name} needs a value."),
                    exit::INVALID_INPUT,
                )
            })?;
        if name == "cursor" {
            cursor = Some(text);
        } else {
            let valid = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
            let value = text
                .parse::<f64>()
                .ok()
                .filter(|value| valid && *value <= 9_007_199_254_740_991.0);
            max_age_ms = Some(value.ok_or_else(|| {
                usage_error(
                    "The flag --max-age-ms must be a whole number of milliseconds.",
                    exit::INVALID_INPUT,
                )
            })?);
        }
    }
    Ok(Resume {
        flags,
        cursor,
        max_age_ms,
    })
}

fn object_at<'a>(value: &'a Value, member: &str) -> &'a Map<String, Value> {
    static EMPTY: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);
    value
        .get(member)
        .and_then(Value::as_object)
        .unwrap_or(&EMPTY)
}

fn is_string_enum(schema: &Value) -> Option<Vec<&str>> {
    let values = schema.get("enum")?.as_array()?;
    let strings: Vec<&str> = values.iter().filter_map(Value::as_str).collect();
    (!values.is_empty() && strings.len() == values.len()).then_some(strings)
}

fn repeated_items(property: &Value, definitions: &Map<String, Value>) -> Option<Value> {
    if property.get("type") != Some(&json!("array")) {
        return None;
    }
    let items = resolve(
        property.get("items").filter(|items| items.is_object())?,
        definitions,
    )
    .clone();
    let simple = is_string_enum(&items).is_some()
        || matches!(
            items.get("type").and_then(Value::as_str),
            Some("integer" | "number" | "string")
        );
    simple.then_some(items)
}

fn flag_value(property: &Value) -> String {
    if let Some(strings) = is_string_enum(property) {
        return strings.join("|");
    }
    if is_attachment_schema(property) {
        return "file".to_owned();
    }
    match property.get("type").and_then(Value::as_str) {
        Some(kind @ ("integer" | "number" | "string")) => kind.to_owned(),
        _ => "json".to_owned(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FlagCase {
    Exact,
    Kebab,
    Any,
}

fn parse_flag_case(raw: Option<&Value>) -> Result<FlagCase, ()> {
    match raw {
        None => Ok(FlagCase::Exact),
        Some(value) => match value.as_str() {
            Some("exact") => Ok(FlagCase::Exact),
            Some("kebab") => Ok(FlagCase::Kebab),
            Some("any") => Ok(FlagCase::Any),
            _ => Err(()),
        },
    }
}

fn flag_case_of(catalog: &Value, target: &str) -> FlagCase {
    let raw = catalog
        .get("targets")
        .and_then(|targets| targets.get(target))
        .and_then(|declared| declared.get("options"))
        .and_then(|options| options.get("cli"))
        .and_then(|cli| cli.get("flagCase"));
    parse_flag_case(raw).unwrap_or(FlagCase::Exact)
}

fn kebab_to_camel(kebab: &str) -> String {
    let mut out = String::with_capacity(kebab.len());
    let mut upper_next = false;
    for ch in kebab.chars() {
        if ch == '-' {
            upper_next = true;
            continue;
        }
        if upper_next {
            out.push(ch.to_ascii_uppercase());
            upper_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

fn cli_flag_name(property: &str, flag_case: FlagCase) -> String {
    if flag_case == FlagCase::Exact {
        return property.to_owned();
    }
    let bytes = property.as_bytes();
    let mut out = String::with_capacity(property.len() + 4);
    for (i, ch) in property.char_indices() {
        if ch == '_' {
            out.push('-');
            continue;
        }
        if ch.is_ascii_uppercase() {
            if i > 0 {
                let prev = bytes[i - 1];
                let prev_lower_or_digit = prev.is_ascii_lowercase() || prev.is_ascii_digit();
                let prev_upper = prev.is_ascii_uppercase();
                let next_lower = bytes.get(i + 1).is_some_and(u8::is_ascii_lowercase);
                if prev_lower_or_digit || (prev_upper && next_lower) {
                    out.push('-');
                }
            }
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

fn cli_flag_spellings(property: &str, flag_case: FlagCase) -> Vec<String> {
    if flag_case == FlagCase::Exact {
        return vec![property.to_owned()];
    }
    let canonical = cli_flag_name(property, flag_case);
    if flag_case == FlagCase::Kebab {
        return vec![canonical];
    }
    let mut spellings = vec![canonical.clone()];
    for candidate in [
        kebab_to_camel(&canonical),
        canonical.replace('-', "_"),
        property.to_owned(),
    ] {
        if !spellings.contains(&candidate) {
            spellings.push(candidate);
        }
    }
    spellings
}

fn normalize_flag_args(
    args: &[String],
    schema: &Value,
    is_event: bool,
    cfg: CliFlagConfig<'_>,
) -> Result<Vec<String>, UsageError> {
    if cfg.flag_case != FlagCase::Any {
        return Ok(args.to_vec());
    }
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return Ok(args.to_vec());
    };
    let definitions = object_at(schema, "$defs");
    let resolved_sets = resolve_cli_flag_sets(Some(schema), cfg);
    let flag_set_props: HashSet<&str> = resolved_sets
        .iter()
        .map(|fs| fs.property.as_str())
        .collect();
    let has_filter_fields =
        !flag_set_props.contains(WHERE) && input_filter_fields(schema).is_some();
    struct SpellingInfo {
        canonical: String,
        takes_value: bool,
        repeated: bool,
    }
    let mut by_spelling: HashMap<String, SpellingInfo> = HashMap::new();
    let mut value_flags_set: HashSet<String> = HashSet::new();
    if is_event {
        for flag in RESUME_FLAGS {
            value_flags_set.insert((*flag).to_owned());
        }
    }
    let mut register =
        |canonical: String, spellings: Vec<String>, takes_value: bool, repeated: bool| {
            for spelling in spellings {
                if takes_value {
                    value_flags_set.insert(format!("--{spelling}"));
                }
                by_spelling.insert(
                    spelling,
                    SpellingInfo {
                        canonical: canonical.clone(),
                        takes_value,
                        repeated,
                    },
                );
            }
        };
    for (prop, declared) in properties {
        if flag_set_props.contains(prop.as_str()) {
            continue;
        }
        let resolved = resolve(declared, definitions);
        let takes_value = resolved.get("type") != Some(&json!("boolean"));
        let repeated =
            repeated_items(resolved, definitions).is_some() || (prop == WHERE && has_filter_fields);
        register(
            cli_flag_name(prop, cfg.flag_case),
            cli_flag_spellings(prop, cfg.flag_case),
            takes_value,
            repeated,
        );
    }
    for fs in &resolved_sets {
        for child in &fs.children {
            let takes_value = child.resolved.get("type") != Some(&json!("boolean"));
            let repeated = repeated_items(&child.resolved, definitions).is_some();
            register(
                child.flag_name.clone(),
                cli_flag_spellings(&child.flag_name, cfg.flag_case),
                takes_value,
                repeated,
            );
        }
    }
    let mut seen: HashMap<String, String> = HashMap::new();
    let mut out = Vec::with_capacity(args.len());
    let mut consume_next = false;
    for arg in args {
        if consume_next {
            out.push(arg.clone());
            consume_next = false;
            continue;
        }
        if arg == "--" || !arg.starts_with("--") {
            out.push(arg.clone());
            continue;
        }
        let Some((given, inline)) = split_flag(arg) else {
            out.push(arg.clone());
            continue;
        };
        let Some(info) = by_spelling.get(given) else {
            out.push(arg.clone());
            if inline.is_none() && value_flags_set.contains(arg) {
                consume_next = true;
            }
            continue;
        };
        if !info.repeated {
            if let Some(first) = seen.get(&info.canonical)
                && first != given
            {
                return Err(usage_error(
                    filled(
                        DUPLICATE_FLAG_SPELLING_MESSAGE,
                        &[
                            ("flag", &info.canonical),
                            ("first", first),
                            ("second", given),
                        ],
                    ),
                    exit::INVALID_INPUT,
                ));
            }
            seen.insert(info.canonical.clone(), given.to_owned());
        }
        match inline {
            Some(value) => out.push(format!("--{}={value}", info.canonical)),
            None => {
                out.push(format!("--{}", info.canonical));
                if info.takes_value {
                    consume_next = true;
                }
            }
        }
    }
    Ok(out)
}

fn check_cli_flags(catalog: &Value, target: &str) -> Vec<String> {
    let Some(declared) = catalog.get("targets").and_then(|t| t.get(target)) else {
        return Vec::new();
    };
    if !target_has_cli_surface(declared) {
        return Vec::new();
    }
    let raw_flag_case = declared
        .get("options")
        .and_then(|options| options.get("cli"))
        .and_then(|cli| cli.get("flagCase"));
    let Ok(flag_case) = parse_flag_case(raw_flag_case) else {
        let place = format!("target {target}");
        return vec![filled(BAD_FLAG_CASE_MESSAGE, &[("where", &place)])];
    };
    let projected = target_catalog(catalog, target);
    let types = object_at(&projected, "$defs");
    let capabilities = object_at(&projected, "capabilities");
    let events = object_at(&projected, "events");
    let mut errors = Vec::new();
    let valid_flag_sets =
        validate_target_flag_sets(catalog, target, capabilities, types, flag_case, &mut errors);

    let mut check_entry = |id: &str, entry: &Value, is_event: bool| {
        let Some(input) = entry.get("input") else {
            return;
        };
        let schema = cli_input_schema(input, types);
        let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
            return;
        };
        let definitions = object_at(&schema, "$defs");
        let entry_flag_sets = (!is_event).then(|| valid_flag_sets.get(id)).flatten();
        let has_views = !is_event && entry.get("views").is_some();
        let mut names: Vec<&String> = properties.keys().collect();
        names.sort();
        let mut seen: HashMap<String, String> = HashMap::new();
        let mut seen_spelling: HashMap<String, String> = HashMap::new();
        let mut record_flag =
            |flag: &str, spellings: &[String], owner: &str, errors: &mut Vec<String>| {
                let previous = seen.get(flag).cloned();
                if let Some(prev) = &previous {
                    errors.push(filled(
                        DUPLICATE_FLAG_NAME_MESSAGE,
                        &[
                            ("id", id),
                            ("first", prev.as_str()),
                            ("second", owner),
                            ("flag", flag),
                        ],
                    ));
                } else {
                    seen.insert(flag.to_owned(), owner.to_owned());
                }
                if flag_case == FlagCase::Any {
                    for spelling in spellings {
                        if let Some(other) = seen_spelling.get(spelling) {
                            if previous.as_deref() != Some(other.as_str()) {
                                errors.push(filled(
                                    DUPLICATE_FLAG_NAME_MESSAGE,
                                    &[
                                        ("id", id),
                                        ("first", other.as_str()),
                                        ("second", owner),
                                        ("flag", spelling.as_str()),
                                    ],
                                ));
                            }
                        } else {
                            seen_spelling.insert(spelling.clone(), owner.to_owned());
                        }
                    }
                }
            };
        for prop in names {
            if let Some(def) = entry_flag_sets.and_then(|sets| sets.get(prop)) {
                let prefix = cli_flag_name(prop, flag_case);
                let child_props = object_at(resolve(&properties[prop], definitions), "properties");
                let mut child_names: Vec<&String> = child_props.keys().collect();
                child_names.sort();
                for child in child_names {
                    let qualified = format!("{prop}.{child}");
                    let flag = match flag_set_child_flag(
                        &prefix,
                        def.primary.as_deref(),
                        child,
                        flag_case,
                    ) {
                        Ok(flag) => flag,
                        Err(bad) => {
                            errors.push(filled(
                                BAD_FLAG_NAME_MESSAGE,
                                &[("id", id), ("property", &qualified), ("flag", &bad)],
                            ));
                            continue;
                        }
                    };
                    let spellings = cli_flag_spellings(&flag, flag_case);
                    record_flag(&flag, &spellings, &qualified, &mut errors);
                    if spellings
                        .iter()
                        .any(|spelling| PROGRAM_FLAGS.contains(&format!("--{spelling}").as_str()))
                    {
                        errors.push(format!(
                            "target {target}: flag set {id}.{qualified} gives the CLI flag --{flag}, which is a reserved flag"
                        ));
                    }
                    if has_views
                        && spellings
                            .iter()
                            .any(|spelling| spelling == "view" || spelling == "json")
                    {
                        errors.push(format!(
                            "target {target}: flag set {id}.{qualified} gives the CLI flag --{flag}, which collides with output view flags"
                        ));
                    }
                }
                continue;
            }
            if flag_case == FlagCase::Exact {
                record_flag(prop, std::slice::from_ref(prop), prop, &mut errors);
                if is_event && resume_words().any(|word| word == prop.as_str()) {
                    errors.push(filled(
                        RESUME_PROPERTY_MESSAGE,
                        &[("id", id), ("flag", prop.as_str())],
                    ));
                }
                continue;
            }
            let flag = cli_flag_name(prop, flag_case);
            if !is_word(&flag) {
                errors.push(filled(
                    BAD_FLAG_NAME_MESSAGE,
                    &[("id", id), ("property", prop.as_str()), ("flag", &flag)],
                ));
                continue;
            }
            let spellings = cli_flag_spellings(prop, flag_case);
            record_flag(&flag, &spellings, prop, &mut errors);
            if spellings
                .iter()
                .any(|spelling| PROGRAM_FLAGS.contains(&format!("--{spelling}").as_str()))
            {
                errors.push(format!(
                    "target {target}: the input property {prop} of {id} gives the CLI flag --{flag}, which is a reserved flag"
                ));
            }
            if is_event
                && spellings
                    .iter()
                    .any(|spelling| resume_words().any(|word| word == spelling.as_str()))
            {
                errors.push(filled(
                    RESUME_PROPERTY_MESSAGE,
                    &[("id", id), ("flag", prop.as_str())],
                ));
            }
        }
    };
    let mut caps: Vec<&String> = capabilities.keys().collect();
    caps.sort();
    for id in caps {
        check_entry(id, &capabilities[id], false);
    }
    let mut evs: Vec<&String> = events.keys().collect();
    evs.sort();
    for id in evs {
        check_entry(id, &events[id], true);
    }
    errors
}

struct CliFlagEntry {
    token: String,
    required: bool,
    description: Option<String>,
    default_value: Option<Value>,
}

fn cli_flag_description(declared: &Value, resolved: &Value) -> Option<String> {
    declared
        .get("description")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .or_else(|| {
            resolved
                .get("description")
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
        })
        .map(str::to_owned)
}

fn build_cli_flag_entry(
    name: &str,
    flag_name: &str,
    declared: &Value,
    definitions: &Map<String, Value>,
    is_required: bool,
    allow_filter: bool,
) -> CliFlagEntry {
    let property = resolve(declared, definitions);
    let flag = if allow_filter && name == WHERE && filter_fields(declared, definitions).is_some() {
        format!("--{flag_name} <filter>...")
    } else if let Some(items) = repeated_items(property, definitions) {
        let item_value = if is_cli_attachment_schema(&items, definitions) {
            "file".to_owned()
        } else {
            flag_value(&items)
        };
        format!("--{flag_name} <{item_value}>...")
    } else if property.get("type") == Some(&json!("boolean")) {
        format!("--{flag_name}")
    } else if standard_input(declared, definitions) == StandardInput::Document {
        format!("--{flag_name} <document>")
    } else if is_cli_attachment_schema(declared, definitions) {
        format!("--{flag_name} <file>")
    } else {
        format!("--{flag_name} <{}>", flag_value(property))
    };
    let token = if is_required {
        flag
    } else {
        format!("[{flag}]")
    };
    let default_value = declared
        .get("default")
        .or_else(|| property.get("default"))
        .cloned();
    CliFlagEntry {
        token,
        required: is_required,
        description: cli_flag_description(declared, property),
        default_value,
    }
}

fn cli_flag_entries(
    input: Option<&Value>,
    is_event: bool,
    cfg: CliFlagConfig<'_>,
) -> Vec<CliFlagEntry> {
    let mut sortable: Vec<(String, String, CliFlagEntry)> = Vec::new();
    if let Some(input) = input
        && let Some(properties) = input.get("properties").and_then(Value::as_object)
    {
        let definitions = object_at(input, "$defs");
        let required = required_set_of(input);
        let resolved_sets = resolve_cli_flag_sets(Some(input), cfg);
        let flag_set_props: HashSet<&str> = resolved_sets
            .iter()
            .map(|fs| fs.property.as_str())
            .collect();
        for (name, declared) in properties {
            if flag_set_props.contains(name.as_str()) {
                continue;
            }
            let flag_name = cli_flag_name(name, cfg.flag_case);
            let entry = build_cli_flag_entry(
                name,
                &flag_name,
                declared,
                definitions,
                required.contains(name.as_str()),
                true,
            );
            sortable.push((flag_name, name.clone(), entry));
        }
        for fs in &resolved_sets {
            for child in &fs.children {
                let entry = build_cli_flag_entry(
                    &child.property,
                    &child.flag_name,
                    &child.declared,
                    definitions,
                    fs.required && child.required,
                    false,
                );
                sortable.push((
                    child.flag_name.clone(),
                    format!("{}.{}", fs.property, child.property),
                    entry,
                ));
            }
        }
    }
    sortable.sort_by(|(a_flag, a_key, a_entry), (b_flag, b_key, b_entry)| {
        b_entry
            .required
            .cmp(&a_entry.required)
            .then_with(|| a_flag.cmp(b_flag))
            .then_with(|| a_key.cmp(b_key))
    });
    let mut entries: Vec<CliFlagEntry> = sortable.into_iter().map(|(_, _, entry)| entry).collect();
    if is_event {
        for (name, description) in CLI_RESUME_FLAG_DESCRIPTIONS {
            let value_type = if name == "max-age-ms" {
                "integer"
            } else {
                "string"
            };
            entries.push(CliFlagEntry {
                token: format!("[--{name} <{value_type}>]"),
                required: false,
                description: Some(description.to_owned()),
                default_value: None,
            });
        }
    }
    entries
}

fn cli_flags(input: &Value, cfg: CliFlagConfig<'_>) -> Vec<String> {
    cli_flag_entries(Some(input), false, cfg)
        .into_iter()
        .map(|entry| entry.token)
        .collect()
}

fn is_help(args: &[String]) -> bool {
    args.iter().any(|arg| arg == "--help" || arg == "-h")
}

fn description_of(entry: &Value) -> &str {
    entry
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn format_help_section(header: &str, entries: Vec<CliFlagEntry>) -> String {
    let mut lines = vec![header.to_owned()];
    for entry in entries {
        lines.push(format!("  {}", entry.token));
        match (entry.description, entry.default_value) {
            (Some(desc), Some(default_val)) => {
                lines.push(format!(
                    "      {desc} (default: {})",
                    canonical_json(&default_val)
                ));
            }
            (Some(desc), None) => {
                lines.push(format!("      {desc}"));
            }
            (None, Some(default_val)) => {
                lines.push(format!("      Default: {}", canonical_json(&default_val)));
            }
            (None, None) => {}
        }
    }
    lines.join("\n")
}

fn help(
    synopsis: &str,
    description: &str,
    input: Option<&Value>,
    is_event: bool,
    positional: &[String],
    cfg: CliFlagConfig<'_>,
) -> String {
    let flag_schema = input
        .filter(|schema| schema.get("properties").is_some())
        .map(|schema| without_properties(schema, positional));
    let arg_entries = positional_entries(input, positional, cfg.flag_case);
    let resolved_sets = resolve_cli_flag_sets(flag_schema.as_ref(), cfg);
    let flag_set_props: Vec<String> = resolved_sets.iter().map(|fs| fs.property.clone()).collect();
    let top_only_schema = flag_schema
        .as_ref()
        .map(|schema| without_properties(schema, &flag_set_props));
    let entries = cli_flag_entries(
        top_only_schema.as_ref(),
        is_event,
        CliFlagConfig::plain(cfg.flag_case),
    );
    let mut sections = vec![format!("Usage: {synopsis}"), description.to_owned()];
    if !arg_entries.is_empty() {
        sections.push(format_help_section("Arguments:", arg_entries));
    }
    if !entries.is_empty() {
        sections.push(format_help_section("Flags:", entries));
    }
    let definitions = object_at(flag_schema.as_ref().unwrap_or(&Value::Null), "$defs");
    for fs in &resolved_sets {
        let req_children: Vec<String> = fs
            .children
            .iter()
            .filter(|child| child.required)
            .map(|child| format!("--{}", child.flag_name))
            .collect();
        let heading = if !fs.required && !req_children.is_empty() {
            format!(
                "{} (requires {} when set):",
                fs.label,
                req_children.join(", ")
            )
        } else {
            format!("{}:", fs.label)
        };
        let child_entries: Vec<CliFlagEntry> = fs
            .children
            .iter()
            .map(|child| {
                build_cli_flag_entry(
                    &child.property,
                    &child.flag_name,
                    &child.declared,
                    definitions,
                    fs.required && child.required,
                    false,
                )
            })
            .collect();
        sections.push(format_help_section(&heading, child_entries));
    }
    if let Some(filters) = top_only_schema.as_ref().and_then(filter_list) {
        sections.push(filters);
    }
    sections.join("\n\n")
}

fn synopsis(
    program: &str,
    id: &str,
    input: Option<&Value>,
    cfg: CliFlagConfig<'_>,
    json_command: &str,
) -> String {
    if let Some(input) = input
        && input.get("properties").is_none()
    {
        return format!("{program} {json_command} '<json>'");
    }
    let entries = cli_flag_entries(input, false, cfg);
    let has_optional = entries.iter().any(|entry| !entry.required);
    let mut words: Vec<String> = std::iter::once(program.to_owned())
        .chain(id.split('.').map(str::to_owned))
        .chain(
            entries
                .into_iter()
                .filter(|entry| entry.required)
                .map(|entry| entry.token),
        )
        .collect();
    if has_optional {
        words.push("[flags]".to_owned());
    }
    words.join(" ")
}

fn event_synopsis(
    program: &str,
    name: &str,
    id: &str,
    input: Option<&Value>,
    flag_case: FlagCase,
) -> String {
    let resume = "[--cursor <string>] [--max-age-ms <integer>]";
    if let Some(input) = input
        && input.get("properties").is_none()
    {
        return format!("{program} {name} {id} '<json>' {resume}");
    }
    let entries = cli_flag_entries(input, true, CliFlagConfig::plain(flag_case));
    let words: Vec<String> = [program.to_owned(), name.to_owned(), id.to_owned()]
        .into_iter()
        .chain(
            entries
                .into_iter()
                .filter(|entry| entry.required)
                .map(|entry| entry.token),
        )
        .chain(["[flags]".to_owned()])
        .collect();
    words.join(" ")
}

fn command_list<'a>(
    prefix: &[String],
    capabilities: impl Iterator<Item = (&'a Vec<String>, String)>,
) -> Option<String> {
    let lines: Vec<String> = capabilities
        .filter(|(path, _)| path.len() > prefix.len() && path.starts_with(prefix))
        .map(|(_, usage)| format!("  {usage}"))
        .collect();
    if prefix.is_empty() || lines.is_empty() {
        return None;
    }
    Some(
        std::iter::once("Commands:".to_owned())
            .chain(lines)
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

fn usage(
    program: &str,
    id: &str,
    input: Option<&Value>,
    cfg: CliFlagConfig<'_>,
    json_command: &str,
) -> String {
    if let Some(input) = input
        && input.get("properties").is_none()
    {
        return format!("{program} {json_command} '<json>'");
    }
    let words: Vec<String> = std::iter::once(program.to_owned())
        .chain(id.split('.').map(str::to_owned))
        .chain(
            input
                .map(|schema| cli_flags(schema, cfg))
                .unwrap_or_default(),
        )
        .collect();
    words.join(" ")
}

fn event_usage(
    program: &str,
    name: &str,
    id: &str,
    input: Option<&Value>,
    flag_case: FlagCase,
) -> String {
    let resume = "[--cursor <string>] [--max-age-ms <integer>]";
    if let Some(input) = input
        && input.get("properties").is_none()
    {
        return format!("{program} {name} {id} '<json>' {resume}");
    }
    let words: Vec<String> = [program.to_owned(), name.to_owned(), id.to_owned()]
        .into_iter()
        .chain(
            input
                .map(|schema| cli_flags(schema, CliFlagConfig::plain(flag_case)))
                .unwrap_or_default(),
        )
        .chain([resume.to_owned()])
        .collect();
    words.join(" ")
}

fn is_word(word: &str) -> bool {
    word.starts_with(|first: char| first.is_ascii_lowercase())
        && word.split('-').all(|part| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|letter| letter.is_ascii_lowercase() || letter.is_ascii_digit())
        })
}

fn is_alias_name(name: &str) -> bool {
    match name.strip_prefix("--") {
        Some(word) => is_word(word),
        None => name.split(' ').count() <= 2 && name.split(' ').all(is_word),
    }
}

fn is_generic(first: &str, name: &Option<String>) -> bool {
    name.as_deref() == Some(first)
}

fn cli_aliases(catalog: &Value, target: &str) -> Aliases {
    let mut result = read_aliases(catalog, target);
    let (generic, errors) = read_generic(catalog, target, &result.aliases);
    result.generic = generic;
    result.errors.extend(errors);
    result
}

fn read_aliases(catalog: &Value, target: &str) -> Aliases {
    let mut result = Aliases {
        aliases: Vec::new(),
        default: None,
        generic: Generic::default(),
        errors: Vec::new(),
    };
    let Some(declared) = catalog
        .get("targets")
        .and_then(|targets| targets.get(target))
    else {
        return result;
    };
    let Some(settings) = declared
        .get("options")
        .filter(|options| options.is_object())
        .and_then(|options| options.get("cli"))
    else {
        return result;
    };
    let place = format!("target {target}");
    let Some(settings) = settings.as_object() else {
        result
            .errors
            .push(filled(SETTINGS_NOT_OBJECT_MESSAGE, &[("where", &place)]));
        return result;
    };
    let errors = &mut result.errors;
    if !target_has_cli_surface(declared) {
        errors.push(filled(NO_CLI_SURFACE_MESSAGE, &[("where", &place)]));
    }
    let empty = json!({});
    let Some(members) = settings.get("aliases").unwrap_or(&empty).as_object() else {
        errors.push(filled(ALIASES_NOT_OBJECT_MESSAGE, &[("where", &place)]));
        return result;
    };

    let types = object_at(catalog, "$defs");
    let capabilities = object_at(catalog, "capabilities");
    let events = object_at(catalog, "events");
    let paths: Vec<String> = capabilities.keys().map(|id| id.replace('.', " ")).collect();
    let mut names: Vec<&String> = members.keys().collect();
    names.sort();
    let aliases = &mut result.aliases;
    for name in names {
        let mut problem = |template: &str, parts: &[(&str, &str)]| {
            let mut all = vec![("where", place.as_str()), ("name", name.as_str())];
            all.extend_from_slice(parts);
            errors.push(filled(template, &all));
        };
        if !is_alias_name(name) {
            problem(BAD_NAME_MESSAGE, &[]);
            continue;
        }
        if PROGRAM_FLAGS.contains(&name.as_str()) {
            problem(RESERVED_NAME_MESSAGE, &[]);
            continue;
        }
        if paths.contains(name) {
            problem(COMMAND_PATH_MESSAGE, &[]);
            continue;
        }
        let value = &members[name];
        let (capability, event) = (value.get("capability"), value.get("event"));
        let named = capability.filter(|id| !id.is_null()).or(event);
        let id = match named.and_then(Value::as_str) {
            Some(id) if value.is_object() && !(capability.is_some() && event.is_some()) => id,
            _ => {
                problem(BAD_TARGET_MESSAGE, &[]);
                continue;
            }
        };
        let unknown: Vec<&str> = value
            .as_object()
            .into_iter()
            .flat_map(Map::keys)
            .map(String::as_str)
            .filter(|key| {
                !["capability", "event", "input", "arguments"].contains(key)
                    && !key.starts_with("x-")
            })
            .collect();
        if !unknown.is_empty() {
            problem(UNKNOWN_MEMBER_MESSAGE, &[("members", &unknown.join(", "))]);
            continue;
        }
        let (kind, entries, what) = if event.is_some() {
            (AliasKind::Event, events, "an event")
        } else {
            (AliasKind::Capability, capabilities, "a capability")
        };
        let Some(entry) = entries.get(id) else {
            problem(NOT_IN_TARGET_MESSAGE, &[("id", id), ("kind", what)]);
            continue;
        };
        let schema = entry.get("input").map(|input| resolve(input, types));
        let properties = schema
            .and_then(|schema| schema.get("properties"))
            .and_then(Value::as_object);
        let fixed = match value.get("input") {
            None => None,
            Some(fixed) => {
                let Some(fixed) = fixed.as_object() else {
                    problem(INPUT_NOT_OBJECT_MESSAGE, &[]);
                    continue;
                };
                let Some(properties) = properties else {
                    problem(NO_PROPERTIES_MESSAGE, &[("id", id)]);
                    continue;
                };
                let extra: Vec<&str> = fixed
                    .keys()
                    .filter(|key| !properties.contains_key(*key))
                    .map(String::as_str)
                    .collect();
                if !extra.is_empty() {
                    problem(
                        NOT_A_PROPERTY_MESSAGE,
                        &[("members", &extra.join(", ")), ("id", id)],
                    );
                    continue;
                }
                Some(fixed.clone())
            }
        };
        let required: Vec<&str> = schema
            .and_then(|schema| schema.get("required"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let id_flag_sets = (kind == AliasKind::Capability)
            .then(|| flag_sets_of(catalog, target, id))
            .flatten();
        let input_properties = properties.map(|properties| InputProperties {
            properties,
            required: &required,
            fixed: fixed.as_ref(),
            types,
            flag_sets: id_flag_sets.as_ref(),
        });
        let arguments = match arguments_of(name, value.get("arguments"), &paths, input_properties) {
            Ok(arguments) => arguments,
            Err((template, argument)) => {
                problem(template, &[("argument", &argument), ("id", id)]);
                continue;
            }
        };
        aliases.push(Alias {
            name: name.clone(),
            kind,
            id: id.to_owned(),
            fixed_input: fixed,
            arguments,
        });
    }

    let Some(named) = settings.get("default") else {
        return result;
    };
    let fallback = named
        .as_str()
        .and_then(|named| result.aliases.iter().find(|alias| alias.name == named))
        .cloned();
    let command_alias = named
        .as_str()
        .is_some_and(|named| !named.starts_with("--") && members.contains_key(named));
    if !command_alias {
        result
            .errors
            .push(filled(BAD_DEFAULT_MESSAGE, &[("where", &place)]));
        return result;
    }
    let Some(fallback) = fallback else {
        return result;
    };
    if !fallback.arguments.is_empty() {
        result.errors.push(filled(
            DEFAULT_ARGUMENTS_MESSAGE,
            &[("where", &place), ("name", &fallback.name)],
        ));
    }
    let flags = alias_flag_names(catalog, target, &fallback, flag_case_of(catalog, target));
    for reserved in PROGRAM_FLAGS {
        if flags.iter().any(|flag| *flag == reserved[2..]) {
            result.errors.push(filled(
                DEFAULT_HAS_RESERVED_FLAG_MESSAGE,
                &[
                    ("where", &place),
                    ("name", &fallback.name),
                    ("flag", reserved),
                ],
            ));
        }
    }
    for alias in &result.aliases {
        if alias
            .name
            .strip_prefix("--")
            .is_some_and(|flag| flags.iter().any(|each| each == flag))
        {
            result.errors.push(filled(
                FLAG_OF_DEFAULT_MESSAGE,
                &[
                    ("where", &place),
                    ("name", &alias.name),
                    ("default", &fallback.name),
                ],
            ));
        }
    }
    result.default = Some(fallback);
    result
}

struct InputProperties<'a> {
    properties: &'a Map<String, Value>,
    required: &'a [&'a str],
    fixed: Option<&'a Map<String, Value>>,
    types: &'a Map<String, Value>,
    flag_sets: Option<&'a CliFlagSets>,
}

const ARGUMENT_FLAG_SET_MESSAGE: &str =
    "{where}: the alias {name} has the argument {argument}, which is a flag set property";

fn arguments_of(
    name: &str,
    member: Option<&Value>,
    paths: &[String],
    input: Option<InputProperties>,
) -> Result<Vec<String>, (&'static str, String)> {
    let Some(member) = member else {
        return Ok(Vec::new());
    };
    let arguments: Option<Vec<String>> = member.as_array().and_then(|items| {
        items
            .iter()
            .map(|item| item.as_str().map(str::to_owned))
            .collect()
    });
    let Some(arguments) = arguments else {
        return Err((ARGUMENTS_NOT_LIST_MESSAGE, String::new()));
    };
    if arguments.is_empty() {
        return Ok(arguments);
    }
    if name.starts_with("--") {
        return Err((FLAG_ALIAS_ARGUMENTS_MESSAGE, String::new()));
    }
    if paths
        .iter()
        .any(|path| path.starts_with(&format!("{name} ")))
    {
        return Err((PREFIX_DEFAULT_ARGUMENTS_MESSAGE, String::new()));
    }
    let Some(input) = input else {
        return Err((ARGUMENTS_NO_PROPERTIES_MESSAGE, String::new()));
    };
    for (index, argument) in arguments.iter().enumerate() {
        let problem = |template| Err((template, argument.clone()));
        let Some(declared) = input.properties.get(argument) else {
            return problem(ARGUMENT_NOT_A_PROPERTY_MESSAGE);
        };
        if input
            .fixed
            .is_some_and(|fixed| fixed.contains_key(argument))
        {
            return problem(ARGUMENT_FIXED_MESSAGE);
        }
        if input
            .flag_sets
            .is_some_and(|sets| sets.contains_key(argument))
        {
            return problem(ARGUMENT_FLAG_SET_MESSAGE);
        }
        if arguments[..index].contains(argument) {
            return problem(ARGUMENT_TWICE_MESSAGE);
        }
        let property = resolve(declared, input.types);
        let repeated = repeated_items(property, input.types).is_some();
        let simple = is_string_enum(property).is_some()
            || matches!(
                property.get("type").and_then(Value::as_str),
                Some("integer" | "number" | "string")
            );
        if !repeated && !simple {
            return problem(ARGUMENT_KIND_MESSAGE);
        }
        if repeated && index + 1 < arguments.len() {
            return problem(REPEATED_NOT_LAST_MESSAGE);
        }
        let required = |name: &String| input.required.contains(&name.as_str());
        if !required(argument) && arguments[index + 1..].iter().any(required) {
            return problem(OPTIONAL_BEFORE_REQUIRED_MESSAGE);
        }
    }
    Ok(arguments)
}

fn alias_input(catalog: &Value, alias: &Alias) -> Option<Value> {
    let input = catalog
        .get(alias.kind.catalog_member())
        .and_then(|entries| entries.get(alias.id.as_str()))
        .and_then(|entry| entry.get("input"))?;
    let input = cli_input_schema(input, object_at(catalog, "$defs"));
    Some(alias_schema(&input, alias.fixed_input.as_ref()))
}

fn alias_flag_names(
    catalog: &Value,
    target: &str,
    alias: &Alias,
    flag_case: FlagCase,
) -> Vec<String> {
    let sets = alias_flag_sets(catalog, target, alias);
    let properties = alias_input(catalog, alias)
        .as_ref()
        .map(|input| input_flag_names(input, CliFlagConfig::new(flag_case, sets.as_ref())))
        .unwrap_or_default();
    let resume = match alias.kind {
        AliasKind::Event => resume_words().map(str::to_owned).collect(),
        AliasKind::Capability => Vec::new(),
    };
    [properties, resume].concat()
}

fn args_with_default_alias(
    args: &[String],
    default_alias: Option<&Alias>,
    aliases: &[Alias],
) -> Vec<String> {
    match (default_alias, args.first()) {
        (None, _) => args.to_vec(),
        (Some(fallback), None) => fallback.name.split(' ').map(str::to_owned).collect(),
        (Some(fallback), Some(head)) => {
            let flag_of_program = PROGRAM_FLAGS.contains(&head.as_str())
                || aliases.iter().any(|alias| alias.name == *head);
            if head.starts_with("--") && !flag_of_program {
                fallback
                    .name
                    .split(' ')
                    .map(str::to_owned)
                    .chain(args.iter().cloned())
                    .collect()
            } else {
                args.to_vec()
            }
        }
    }
}

enum AliasOfArgs<'a> {
    Alias { alias: &'a Alias, words: usize },
    UnknownCommand(Vec<String>),
    None,
}

fn alias_of_args<'a>(
    args: &[String],
    aliases: &'a [Alias],
    paths: &[Vec<String>],
) -> AliasOfArgs<'a> {
    let starts_args = |words: &[String]| {
        words.len() <= args.len() && words.iter().zip(args).all(|(word, arg)| word == arg)
    };
    if paths.iter().any(|path| starts_args(path)) {
        return AliasOfArgs::None;
    }
    let Some(first) = args.first() else {
        return AliasOfArgs::None;
    };
    let two_words = args.get(1).and_then(|second| {
        let name = format!("{first} {second}");
        aliases.iter().find(|alias| alias.name == name)
    });
    let Some(alias) = two_words.or_else(|| aliases.iter().find(|alias| alias.name == *first))
    else {
        return AliasOfArgs::None;
    };
    let words: Vec<String> = alias.name.split(' ').map(str::to_owned).collect();
    let under: Vec<&Vec<String>> = paths
        .iter()
        .filter(|path| path.len() > words.len() && path.starts_with(&words))
        .collect();
    let next = args.get(words.len());
    if under.iter().any(|path| next == path.get(words.len())) {
        return AliasOfArgs::None;
    }
    let prefix = !under.is_empty();
    let group = alias.arguments.is_empty()
        && two_words.is_none()
        && aliases
            .iter()
            .any(|other| other.name.starts_with(&format!("{first} ")));
    match next {
        Some(next) if (prefix || group) && is_word(next) => {
            AliasOfArgs::UnknownCommand([words, vec![next.clone()]].concat())
        }
        _ => AliasOfArgs::Alias {
            alias,
            words: words.len(),
        },
    }
}

fn no_flags() -> Value {
    json!({ "type": "object", "properties": {} })
}

fn alias_schema(input: &Value, fixed: Option<&Map<String, Value>>) -> Value {
    match fixed {
        Some(fixed) => without_properties(input, &fixed.keys().cloned().collect::<Vec<_>>()),
        None => input.clone(),
    }
}

fn alias_usage(
    program: &str,
    alias: &Alias,
    input: Option<&Value>,
    cfg: CliFlagConfig<'_>,
) -> String {
    let flags = match input {
        None => Vec::new(),
        Some(input) if input.get("properties").is_none() => vec!["'<json>'".to_owned()],
        Some(input) => positional_usage(input, &alias.arguments, cfg.flag_case)
            .into_iter()
            .chain(cli_flags(&without_properties(input, &alias.arguments), cfg))
            .collect(),
    };
    let resume = match alias.kind {
        AliasKind::Event => Some("[--cursor <string>] [--max-age-ms <integer>]".to_owned()),
        AliasKind::Capability => None,
    };
    [program.to_owned(), alias.name.clone()]
        .into_iter()
        .chain(flags)
        .chain(resume)
        .collect::<Vec<_>>()
        .join(" ")
}

fn alias_synopsis(
    program: &str,
    alias: &Alias,
    input: Option<&Value>,
    cfg: CliFlagConfig<'_>,
) -> String {
    if let Some(input) = input
        && input.get("properties").is_none()
    {
        let resume = match alias.kind {
            AliasKind::Event => Some("[--cursor <string>] [--max-age-ms <integer>]".to_owned()),
            AliasKind::Capability => None,
        };
        return [
            program.to_owned(),
            alias.name.clone(),
            "'<json>'".to_owned(),
        ]
        .into_iter()
        .chain(resume)
        .collect::<Vec<_>>()
        .join(" ");
    }
    let flag_schema = input.map(|schema| without_properties(schema, &alias.arguments));
    let entries = cli_flag_entries(flag_schema.as_ref(), alias.kind == AliasKind::Event, cfg);
    let has_optional = entries.iter().any(|entry| !entry.required);
    let mut words = vec![program.to_owned(), alias.name.clone()];
    if let Some(input) = input {
        words.extend(positional_usage(input, &alias.arguments, cfg.flag_case));
    }
    words.extend(
        entries
            .into_iter()
            .filter(|entry| entry.required)
            .map(|entry| entry.token),
    );
    if has_optional {
        words.push("[flags]".to_owned());
    }
    words.join(" ")
}

fn positional_entries(
    input: Option<&Value>,
    names: &[String],
    flag_case: FlagCase,
) -> Vec<CliFlagEntry> {
    let Some(input) = input else {
        return Vec::new();
    };
    if names.is_empty() || input.get("properties").is_none() {
        return Vec::new();
    }
    let properties = object_at(input, "properties");
    let definitions = object_at(input, "$defs");
    let required = input.get("required").and_then(Value::as_array);
    names
        .iter()
        .map(|name| {
            let declared = properties.get(name).unwrap_or(&Value::Null);
            let property = resolve(declared, definitions);
            let items = repeated_items(property, definitions);
            let values = is_string_enum(items.as_ref().unwrap_or(property));
            let part = format!(
                "<{}>{}",
                values.map_or_else(|| cli_flag_name(name, flag_case), |values| values.join("|")),
                if items.is_some() { "..." } else { "" }
            );
            let is_required =
                required.is_some_and(|required| required.iter().any(|each| each == name));
            let token = if is_required {
                part
            } else {
                format!("[{part}]")
            };
            let default_value = declared
                .get("default")
                .or_else(|| property.get("default"))
                .cloned();
            CliFlagEntry {
                token,
                required: is_required,
                description: cli_flag_description(declared, property),
                default_value,
            }
        })
        .collect()
}

fn positional_usage(input: &Value, names: &[String], flag_case: FlagCase) -> Vec<String> {
    positional_entries(Some(input), names, flag_case)
        .into_iter()
        .map(|entry| entry.token)
        .collect()
}

fn positional_properties<'a>(
    input: &'a Value,
    names: &'a [String],
) -> impl Iterator<Item = (&'a String, &'a Value, Option<Value>)> {
    let properties = object_at(input, "properties");
    let definitions = object_at(input, "$defs");
    names.iter().map(move |name| {
        let property = resolve(properties.get(name).unwrap_or(&Value::Null), definitions);
        (name, property, repeated_items(property, definitions))
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Position {
    name: String,
    repeated: bool,
}

fn positions(arguments: &[String], input: &Value, flag_case: FlagCase) -> Vec<Position> {
    positional_properties(input, arguments)
        .map(|(name, _, items)| Position {
            name: cli_flag_name(name, flag_case),
            repeated: items.is_some(),
        })
        .collect()
}

fn value_flags(kind: AliasKind, input: &Value, cfg: CliFlagConfig<'_>) -> Vec<String> {
    let properties = object_at(input, "properties");
    let definitions = object_at(input, "$defs");
    let resolved_sets = resolve_cli_flag_sets(Some(input), cfg);
    let flag_set_props: HashSet<&str> = resolved_sets
        .iter()
        .map(|fs| fs.property.as_str())
        .collect();
    let resume = if kind == AliasKind::Event {
        RESUME_FLAGS.as_slice()
    } else {
        &[]
    };
    let mut flags: Vec<String> = properties
        .iter()
        .filter(|(name, property)| {
            !flag_set_props.contains(name.as_str())
                && resolve(property, definitions).get("type") != Some(&json!("boolean"))
        })
        .flat_map(|(name, _)| {
            cli_flag_spellings(name, cfg.flag_case)
                .into_iter()
                .map(|spelling| format!("--{spelling}"))
        })
        .collect();
    for fs in &resolved_sets {
        for child in &fs.children {
            if child.resolved.get("type") != Some(&json!("boolean")) {
                for spelling in cli_flag_spellings(&child.flag_name, cfg.flag_case) {
                    flags.push(format!("--{spelling}"));
                }
            }
        }
    }
    flags.extend(resume.iter().map(|flag| (*flag).to_owned()));
    flags
}

fn flags_and_values(
    kind: AliasKind,
    arguments: &[String],
    schema: &Value,
    cfg: CliFlagConfig<'_>,
    args: &[String],
) -> Result<Vec<String>, UsageError> {
    let reads_flags = match kind {
        AliasKind::Event => schema.get("properties").is_some(),
        AliasKind::Capability => !arguments.is_empty(),
    };
    if !reads_flags {
        return Ok(args.to_vec());
    }
    match read_arguments(
        args,
        &positions(arguments, schema, cfg.flag_case),
        &value_flags(kind, schema, cfg),
    ) {
        ArgumentsRead::Read(args) => Ok(args),
        ArgumentsRead::MissingValue(flag) => Err(usage_error(
            format!("The flag {flag} needs a value."),
            exit::INVALID_INPUT,
        )),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum ArgumentsRead {
    Read(Vec<String>),
    MissingValue(String),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Flag,
    FlagValue,
    Positional,
}

fn read_arguments(
    args: &[String],
    positions: &[Position],
    value_flags: &[String],
) -> ArgumentsRead {
    let takes_value = |arg: &String, role: Role| {
        role == Role::Flag && !arg.contains('=') && value_flags.contains(arg)
    };
    let mut roles: Vec<Role> = Vec::new();
    for (index, arg) in args.iter().enumerate() {
        let is_value = index > 0 && takes_value(&args[index - 1], roles[index - 1]);
        roles.push(if is_value {
            Role::FlagValue
        } else if arg != "-" && arg.starts_with('-') {
            Role::Flag
        } else {
            Role::Positional
        });
    }
    if let (Some(last), Some(role)) = (args.last(), roles.last())
        && takes_value(last, *role)
    {
        return ArgumentsRead::MissingValue(last.clone());
    }
    let given: Vec<&str> = args
        .iter()
        .zip(&roles)
        .filter(|(_, role)| **role == Role::Flag)
        .filter_map(|(arg, _)| split_flag(arg).map(|(name, _)| name))
        .collect();
    let open: Vec<&Position> = positions
        .iter()
        .filter(|position| !given.contains(&position.name.as_str()))
        .collect();
    let mut read = Vec::new();
    let mut next = 0;
    for (arg, role) in args.iter().zip(&roles) {
        match role {
            Role::Flag => read.push(arg.clone()),
            Role::FlagValue => {
                if let Some(flag) = read.last_mut() {
                    *flag = format!("{flag}={arg}");
                }
            }
            Role::Positional => match open.get(next) {
                Some(position) => {
                    read.push(format!("--{}={arg}", position.name));
                    if !position.repeated {
                        next += 1;
                    }
                }
                None => read.push(arg.clone()),
            },
        }
    }
    ArgumentsRead::Read(read)
}

enum PendingAttachment {
    Single { name: String, spec: String },
    Repeated { name: String, specs: Vec<String> },
}

async fn upload_cli_attachment<C: Send + Sync + 'static>(
    spec: &str,
    io: &mut CliIo,
    session: &Session<C>,
    capability_id: Option<&str>,
) -> Result<String, UsageError> {
    let (name, media_type, body, size): (String, String, AttachmentStream, Option<u64>) = if spec
        == FROM_STANDARD_INPUT
    {
        let bytes = (io.stdin)().map_err(|error| {
            usage_error(
                format!("Failed to read standard input: {error}"),
                exit::INVALID_INPUT,
            )
        })?;
        let size = bytes.len() as u64;
        (
            "stdin".to_owned(),
            ATTACHMENT_DEFAULT_MEDIA_TYPE.to_owned(),
            bytes_stream(bytes),
            Some(size),
        )
    } else {
        let path = std::path::PathBuf::from(spec);
        let metadata = std::fs::metadata(&path).map_err(|_| {
            usage_error(
                format!("Attachment file not found: {spec}."),
                exit::INVALID_INPUT,
            )
        })?;
        if !metadata.is_file() {
            return Err(usage_error(
                format!("Attachment path is not a file: {spec}."),
                exit::INVALID_INPUT,
            ));
        }
        let file = std::fs::File::open(&path).map_err(|_| {
            usage_error(
                format!("Attachment file cannot be opened: {spec}."),
                exit::INVALID_INPUT,
            )
        })?;
        let size = metadata.len();
        let raw_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(ATTACHMENT_DEFAULT_NAME);
        let name = sanitize_attachment_name(Some(raw_name));
        let media_type = media_type_for_extension(&name).to_owned();
        let (tx, rx) = mpsc::channel::<Result<Bytes, AttachmentError>>(4);
        tokio::task::spawn_blocking(move || {
            use std::io::Read;
            let mut reader = file;
            let mut chunk = vec![0_u8; 64 * 1024];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(read) => {
                        if tx
                            .blocking_send(Ok(Bytes::copy_from_slice(&chunk[..read])))
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(error) => {
                        let _ =
                            tx.blocking_send(Err(AttachmentError::store_error(error.to_string())));
                        break;
                    }
                }
            }
        });
        let stream: AttachmentStream = futures::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        })
        .boxed();
        (name, media_type, stream, Some(size))
    };

    let forwarded = capability_id.and_then(|id| session.forwarded_attachment_store(id));
    let meta = match forwarded {
        Some(store) => store
            .put(StorePutInput {
                owner: session.attachment_owner().to_owned(),
                retained: false,
                name,
                media_type,
                body,
                size,
                max_bytes: None,
                expected_sha256: None,
            })
            .await
            .map_err(|error| usage_error(error.message, exit::INVALID_INPUT))?,
        None => {
            let mut put = AttachmentPutInput::from_stream(body)
                .name(name)
                .media_type(media_type);
            if let Some(size) = size {
                put = put.size(size);
            }
            session
                .attachments()
                .put(put)
                .await
                .map_err(|error| usage_error(error.message, exit::INVALID_INPUT))?
        }
    };
    Ok(meta.handle)
}

struct FlagTarget<'a> {
    flag_set: Option<&'a str>,
    name: &'a str,
    declared: &'a Value,
    resolved: &'a Value,
}

struct StdinTarget<'a> {
    flag_set: Option<&'a str>,
    name: &'a str,
    flag_name: String,
    property: &'a Value,
}

struct RepeatedFlag<'a> {
    flag_set: Option<&'a str>,
    name: &'a str,
    flag_name: String,
    items: Value,
    values: Vec<String>,
}

fn insert_flag_value(
    input: &mut Map<String, Value>,
    flag_set_values: &mut HashMap<String, Map<String, Value>>,
    flag_set: Option<&str>,
    name: &str,
    value: Value,
) {
    match flag_set {
        Some(fs) => {
            flag_set_values
                .entry(fs.to_owned())
                .or_default()
                .insert(name.to_owned(), value);
        }
        None => {
            input.insert(name.to_owned(), value);
        }
    }
}

async fn parse_flags<C: Send + Sync + 'static>(
    args: &[String],
    schema: &Value,
    cfg: CliFlagConfig<'_>,
    io: &mut CliIo,
    session: &Session<C>,
    capability_id: Option<&str>,
) -> Result<Map<String, Value>, UsageError> {
    let properties = object_at(schema, "properties");
    let definitions = object_at(schema, "$defs");
    let resolved_sets = resolve_cli_flag_sets(Some(schema), cfg);
    let flag_set_props: HashSet<&str> = resolved_sets
        .iter()
        .map(|fs| fs.property.as_str())
        .collect();
    let mut flag_targets: HashMap<String, FlagTarget<'_>> = HashMap::new();
    for (prop, declared) in properties {
        if flag_set_props.contains(prop.as_str()) {
            continue;
        }
        flag_targets.insert(
            cli_flag_name(prop, cfg.flag_case),
            FlagTarget {
                flag_set: None,
                name: prop.as_str(),
                declared,
                resolved: resolve(declared, definitions),
            },
        );
    }
    for fs in &resolved_sets {
        for child in &fs.children {
            flag_targets.insert(
                child.flag_name.clone(),
                FlagTarget {
                    flag_set: Some(fs.property.as_str()),
                    name: child.property.as_str(),
                    declared: &child.declared,
                    resolved: &child.resolved,
                },
            );
        }
    }
    let mut input = Map::new();
    let mut flag_set_provided: HashMap<String, HashSet<String>> = HashMap::new();
    let mut flag_set_values: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut from_standard_input: Option<StdinTarget<'_>> = None;
    let mut stdin_attachment_used = false;
    let mut pending_attachments: Vec<PendingAttachment> = Vec::new();
    let mut repeated: Vec<RepeatedFlag<'_>> = Vec::new();
    let filter_fields = (!flag_set_props.contains(WHERE))
        .then(|| input_filter_fields(schema))
        .flatten();
    let mut filter_texts: Vec<String> = Vec::new();
    let mut remaining = args.iter();
    while let Some(arg) = remaining.next() {
        let Some((flag_name, inline)) = split_flag(arg) else {
            return Err(usage_error(
                format!("Unexpected argument {arg}."),
                exit::INVALID_INPUT,
            ));
        };
        let Some(target) = flag_targets.get(flag_name) else {
            return Err(usage_error(
                format!("Unknown flag --{flag_name}."),
                exit::INVALID_INPUT,
            ));
        };
        let (flag_set, name, declared, property) = (
            target.flag_set,
            target.name,
            target.declared,
            target.resolved,
        );
        if let Some(fs) = flag_set {
            flag_set_provided
                .entry(fs.to_owned())
                .or_default()
                .insert(name.to_owned());
        }
        if property.get("type") == Some(&json!("boolean")) {
            insert_flag_value(
                &mut input,
                &mut flag_set_values,
                flag_set,
                name,
                json!(inline.is_none_or(|value| value == "true")),
            );
            continue;
        }
        let text = inline
            .map(str::to_owned)
            .or_else(|| remaining.next().cloned())
            .ok_or_else(|| {
                usage_error(
                    format!("The flag --{flag_name} needs a value."),
                    exit::INVALID_INPUT,
                )
            })?;
        if flag_set.is_none() && name == WHERE && filter_fields.is_some() {
            filter_texts.push(text);
            continue;
        }
        if flag_set.is_none() && is_cli_attachment_schema(declared, definitions) {
            if text == FROM_STANDARD_INPUT {
                if from_standard_input.is_some() || stdin_attachment_used {
                    return Err(usage_error(
                        TWO_STANDARD_INPUTS_MESSAGE,
                        exit::INVALID_INPUT,
                    ));
                }
                stdin_attachment_used = true;
            }
            if let Some(PendingAttachment::Single { spec, .. }) =
                pending_attachments.iter_mut().find(
                    |entry| matches!(entry, PendingAttachment::Single { name: n, .. } if n == name),
                )
            {
                *spec = text;
            } else {
                pending_attachments.push(PendingAttachment::Single {
                    name: name.to_owned(),
                    spec: text,
                });
            }
            input.remove(name);
            continue;
        }
        if text == FROM_STANDARD_INPUT
            && standard_input(declared, definitions) != StandardInput::None
        {
            if from_standard_input.is_some() || stdin_attachment_used {
                return Err(usage_error(
                    TWO_STANDARD_INPUTS_MESSAGE,
                    exit::INVALID_INPUT,
                ));
            }
            from_standard_input = Some(StdinTarget {
                flag_set,
                name,
                flag_name: flag_name.to_owned(),
                property,
            });
            match flag_set {
                Some(fs) => {
                    if let Some(vals) = flag_set_values.get_mut(fs) {
                        vals.shift_remove(name);
                    }
                }
                None => {
                    input.remove(name);
                }
            }
            continue;
        }
        match repeated_items(property, definitions) {
            None => {
                insert_flag_value(
                    &mut input,
                    &mut flag_set_values,
                    flag_set,
                    name,
                    value_of(flag_name, &text, property)?,
                );
            }
            Some(items) if flag_set.is_none() && is_attachment_schema(&items) => {
                if text == FROM_STANDARD_INPUT {
                    if from_standard_input.is_some() || stdin_attachment_used {
                        return Err(usage_error(
                            TWO_STANDARD_INPUTS_MESSAGE,
                            exit::INVALID_INPUT,
                        ));
                    }
                    stdin_attachment_used = true;
                }
                if let Some(PendingAttachment::Repeated { specs, .. }) = pending_attachments
                    .iter_mut()
                    .find(|entry| {
                        matches!(entry, PendingAttachment::Repeated { name: n, .. } if n == name)
                    })
                {
                    specs.push(text);
                } else {
                    pending_attachments.push(PendingAttachment::Repeated {
                        name: name.to_owned(),
                        specs: vec![text],
                    });
                }
            }
            Some(items) => {
                match repeated
                    .iter_mut()
                    .find(|group| group.flag_set == flag_set && group.name == name)
                {
                    Some(group) => group.values.push(text),
                    None => repeated.push(RepeatedFlag {
                        flag_set,
                        name,
                        flag_name: flag_name.to_owned(),
                        items,
                        values: vec![text],
                    }),
                }
            }
        }
    }
    for group in repeated {
        let json_array = match group.values.as_slice() {
            [only] => serde_json::from_str::<Value>(only)
                .ok()
                .filter(Value::is_array),
            _ => None,
        };
        let value = match json_array {
            Some(array) => array,
            None => Value::Array(
                group
                    .values
                    .iter()
                    .map(|text| value_of(&group.flag_name, text, &group.items))
                    .collect::<Result<_, _>>()?,
            ),
        };
        insert_flag_value(
            &mut input,
            &mut flag_set_values,
            group.flag_set,
            group.name,
            value,
        );
    }
    if let Some(fields) = filter_fields.filter(|_| !filter_texts.is_empty()) {
        input.insert(WHERE.to_owned(), filters(&fields, &filter_texts)?);
    }
    let from_standard_input = from_standard_input.filter(|target| match target.flag_set {
        None => !input.contains_key(target.name),
        Some(fs) => !flag_set_values
            .get(fs)
            .is_some_and(|vals| vals.contains_key(target.name)),
    });
    let has_pending_attachment = |name: &str| {
        pending_attachments.iter().any(|entry| match entry {
            PendingAttachment::Single { name: n, .. }
            | PendingAttachment::Repeated { name: n, .. } => n == name,
        })
    };
    for name in schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if flag_set_props.contains(name) {
            continue;
        }
        let is_stdin = matches!(
            &from_standard_input,
            Some(target) if target.flag_set.is_none() && target.name == name
        );
        if !input.contains_key(name) && !is_stdin && !has_pending_attachment(name) {
            return Err(usage_error(
                format!(
                    "The flag --{} is required.",
                    cli_flag_name(name, cfg.flag_case)
                ),
                exit::INVALID_INPUT,
            ));
        }
    }
    if let Some(error) = check_flag_sets(&resolved_sets, &flag_set_provided) {
        return Err(usage_error(error, exit::INVALID_INPUT));
    }
    if let Some(target) = from_standard_input {
        let text = standard_input_text(io)?;
        insert_flag_value(
            &mut input,
            &mut flag_set_values,
            target.flag_set,
            target.name,
            value_of(&target.flag_name, &text, target.property)?,
        );
    }
    for pending in pending_attachments {
        match pending {
            PendingAttachment::Single { name, spec } => {
                let handle = upload_cli_attachment(&spec, io, session, capability_id).await?;
                input.insert(name, json!(handle));
            }
            PendingAttachment::Repeated { name, specs } => {
                let mut handles = Vec::with_capacity(specs.len());
                for spec in specs {
                    handles.push(json!(
                        upload_cli_attachment(&spec, io, session, capability_id).await?
                    ));
                }
                input.insert(name, Value::Array(handles));
            }
        }
    }
    input.extend(reconstruct_flag_sets(&resolved_sets, &flag_set_values));
    Ok(input)
}

/// The finite number that a text gives, as `Number` gives it in JavaScript: a whole number is an integer in JSON.
fn number_value(text: &str) -> Option<Value> {
    let number = text
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|number| number.is_finite())?;
    Some(
        if number.fract() == 0.0 && number.abs() < 9_007_199_254_740_992.0 {
            json!(number as i64)
        } else {
            json!(number)
        },
    )
}

fn value_of(name: &str, text: &str, property: &Value) -> Result<Value, UsageError> {
    if let Some(strings) = is_string_enum(property) {
        if !strings.contains(&text) {
            return Err(usage_error(
                format!("The flag --{name} must be one of: {}.", strings.join(", ")),
                exit::INVALID_INPUT,
            ));
        }
        return Ok(json!(text));
    }
    match property.get("type").and_then(Value::as_str) {
        Some(kind @ ("integer" | "number")) => number_value(text)
            .filter(|number| kind == "number" || number.as_f64().is_some_and(|n| n.fract() == 0.0))
            .ok_or_else(|| {
                let kind = if kind == "integer" {
                    "an integer"
                } else {
                    "a number"
                };
                usage_error(
                    format!("The flag --{name} must be {kind}."),
                    exit::INVALID_INPUT,
                )
            }),
        Some("string") => Ok(json!(text)),
        _ => serde_json::from_str(text).map_err(|_| {
            usage_error(
                format!("The flag --{name} must be JSON."),
                exit::INVALID_INPUT,
            )
        }),
    }
}
