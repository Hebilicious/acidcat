#!/usr/bin/env node
import { dirname, resolve } from "node:path";

import { NodeChildProcessSpawner, NodeFileSystem, NodePath, NodeRuntime, NodeStdio, NodeTerminal } from "@effect/platform-node-shared";
import { canonicalText } from "@acid-cat/catalog";
import { Console, Data, Effect, FileSystem, Layer, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { check, isCatalog, targetCatalog } from "@acid-cat/toolkit";
import { codecBindings } from "@acid-cat/toolkit/capnp-bindings";
import { DEADLINE, parseJson } from "@acid-cat/toolkit/conform-primitives";
import { generate, generateCapnp, generateProto, GenerateError, parseCapnpLockfile, parseProtoLockfile } from "@acid-cat/toolkit/generate";
import type { CapnpLockfile, ProtoLockfile } from "@acid-cat/toolkit/generate";
import packageJson from "../package.json" with { type: "json" };

class UnreadableFile extends Data.TaggedError("UnreadableFile")<{ readonly file: string; readonly reason: string }> {}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const readText = Effect.fn("readText")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(file)
    .pipe(Effect.mapError((error) => new UnreadableFile({ file, reason: `the file cannot be read: ${error.message}` })));
});

const writeText = Effect.fn("writeText")(function* (file: string, content: string, createParent = false) {
  const fs = yield* FileSystem.FileSystem;
  const mapWriteError = Effect.mapError((error: { readonly message: string }) => new UnreadableFile({ file, reason: `the file cannot be written: ${error.message}` }));
  if (createParent) {
    const parent = dirname(file);
    if (parent !== "" && parent !== ".") yield* fs.makeDirectory(parent, { recursive: true }).pipe(mapWriteError);
  }
  yield* fs.writeFileString(file, content).pipe(mapWriteError);
});

const readCatalog = Effect.fn("readCatalog")(function* (file: string) {
  const text = yield* readText(file);
  const document = yield* Effect.try({
    try: () => parseJson(text),
    catch: (error) => new UnreadableFile({ file, reason: `the file is not JSON: ${messageOf(error)}` }),
  });
  return { text, document };
});

const reportUnreadable = (error: UnreadableFile) => Effect.andThen(Console.error(`${error.file}: error: ${error.reason}`), fail);

const fail = Effect.sync(() => {
  process.exitCode = 1;
});

const files = Argument.String("catalog").pipe(
  Argument.withDescription("A catalog file, such as acidcat.catalog.json"),
  Argument.variadic({ min: 1 }),
);

const output = Flag.Literals("output", ["human", "json"]).pipe(
  Flag.withDescription("human: text for a person. json: one JSON document on standard output, for a script or an agent"),
  Flag.withDefault("human"),
);

const printJson = (value: unknown) => Effect.sync(() => process.stdout.write(`${JSON.stringify(value)}\n`));

const checkCommand = Command.make(
  "check",
  {
    files,
    strict: Flag.Boolean("strict").pipe(Flag.withDescription("Fail on warnings too"), Flag.withDefault(false)),
    output,
  },
  Effect.fn(function* ({ files, strict, output }) {
    let failed = false;
    const reports = [];
    for (const file of files) {
      const report = yield* readCatalog(file).pipe(
        Effect.map(({ text, document }) => check(document, text)),
        Effect.catchTag("UnreadableFile", (error) => Effect.succeed({ errors: [error.reason], warnings: [] })),
      );
      reports.push({ file, ...report });
      failed ||= report.errors.length > 0 || (strict && report.warnings.length > 0);
    }
    if (output === "json") {
      yield* printJson({ conforms: !failed, catalogs: reports });
      if (failed) return yield* fail;
      return;
    }
    for (const { file, errors, warnings } of reports) {
      for (const error of errors) yield* Console.error(`${file}: error: ${error}`);
      for (const warning of warnings) yield* Console.error(`${file}: warning: ${warning}`);
    }
    if (failed) return yield* fail;
    yield* Console.log(files.length === 1 ? "The catalog conforms." : "Every catalog conforms.");
  }),
).pipe(Command.withDescription("Check that catalogs conform to the specification."));

const formatCommand = Command.make(
  "format",
  {
    files,
    write: Flag.Boolean("write").pipe(Flag.withDescription("Rewrite each file instead of printing it"), Flag.withDefault(false)),
  },
  Effect.fn(function* ({ files, write }) {
    for (const file of files) {
      const { document } = yield* readCatalog(file);
      const text = canonicalText(document);
      if (write) yield* writeText(file, text);
      else yield* Effect.sync(() => process.stdout.write(text));
    }
  }, Effect.catchTag("UnreadableFile", reportUnreadable)),
).pipe(Command.withDescription("Write catalogs in canonical form."));

const generateCommand = Command.make(
  "generate",
  {
    file: Argument.String("catalog"),
    core: Flag.Literals("core", ["effect", "ts", "rust", "go", "capnp", "proto"]).pipe(Flag.optional),
    capnp: Flag.Boolean("capnp").pipe(
      Flag.withDescription("Generate a Cap'n Proto schema (.capnp) and deterministic ordinal lockfile (.capnp.lock.json)"),
      Flag.withDefault(false),
    ),
    proto: Flag.Boolean("proto").pipe(
      Flag.withDescription("Generate a Protobuf3 pure-message schema (.proto) and deterministic field-number lockfile (.proto.lock.json)"),
      Flag.withDefault(false),
    ),
    protoPackage: Flag.String("proto-package").pipe(
      Flag.withDescription("Protobuf package name for --proto (defaults to a lower_snake_case name derived from the catalog title)"),
      Flag.optional,
    ),
    nanopb: Flag.Boolean("nanopb").pipe(
      Flag.withDescription("Validate static nanopb bounds and emit a companion .options file (requires --proto)"),
      Flag.withDefault(false),
    ),
    messagesOnly: Flag.Boolean("messages-only").pipe(
      Flag.withDescription("Emit only Cap'n Proto structs and enums with no RPC interface blocks (requires --capnp)"),
      Flag.withDefault(false),
    ),
    out: Flag.String("out").pipe(Flag.optional),
    bindings: Flag.String("bindings").pipe(Flag.withDescription("Write typed Cap’n Proto RPC codec bindings for all cores"), Flag.optional),
    lock: Flag.String("lock").pipe(
      Flag.withDescription("Path to the Cap'n Proto or Protobuf lockfile (defaults to <out>.lock.json)"),
      Flag.optional,
    ),
    acidcatImport: Flag.String("acidcat-import").pipe(
      Flag.withDescription("Cap'n Proto import path for schemas/acidcat.capnp instead of embedding shared protocol types"),
      Flag.optional,
    ),
    target: Flag.String("target").pipe(
      Flag.withDescription("Keep only the capabilities, events, targets and types of these targets"),
      Flag.atLeast(0),
    ),
    checkOnly: Flag.Boolean("check").pipe(Flag.withDescription("Check the generated file without writing it"), Flag.withDefault(false)),
  },
  Effect.fn(function* ({ file, core, capnp, proto, protoPackage, nanopb, messagesOnly, out, bindings, lock, acidcatImport, target, checkOnly }) {
    if (capnp && proto) {
      yield* Console.error("Cannot combine --capnp with --proto.");
      return yield* fail;
    }
    const selectedCore = Option.isSome(core) ? core.value : capnp ? "capnp" : proto ? "proto" : undefined;
    if (selectedCore === undefined) {
      yield* Console.error("Give --core <effect|ts|rust|go|capnp|proto>, --capnp, or --proto.");
      return yield* fail;
    }
    if (capnp && Option.isSome(core) && core.value !== "capnp") {
      yield* Console.error("Cannot combine --capnp with --core " + core.value + ".");
      return yield* fail;
    }
    if (proto && Option.isSome(core) && core.value !== "proto") {
      yield* Console.error("Cannot combine --proto with --core " + core.value + ".");
      return yield* fail;
    }
    if (messagesOnly && selectedCore !== "capnp") {
      yield* Console.error("--messages-only requires --capnp.");
      return yield* fail;
    }
    if (messagesOnly && Option.isSome(acidcatImport)) {
      yield* Console.error("--messages-only cannot be combined with --acidcat-import.");
      return yield* fail;
    }
    if (Option.isSome(bindings) && (selectedCore !== "capnp" || Option.isSome(acidcatImport))) {
      yield* Console.error("--bindings requires --capnp with embedded protocol types.");
      return yield* fail;
    }
    if (Option.isSome(acidcatImport) && selectedCore !== "capnp") {
      yield* Console.error("--acidcat-import requires --capnp.");
      return yield* fail;
    }
    if (nanopb && selectedCore !== "proto") {
      yield* Console.error("--nanopb requires --proto.");
      return yield* fail;
    }
    if (Option.isSome(protoPackage) && selectedCore !== "proto") {
      yield* Console.error("--proto-package requires --proto.");
      return yield* fail;
    }
    const { document } = yield* readCatalog(file);
    const { errors } = check(document);
    if (errors.length > 0 || !isCatalog(document)) {
      yield* Console.error(`${file}: ${errors.join("\n")}`);
      return yield* fail;
    }
    if (selectedCore === "proto") {
      const outPath = Option.isSome(out) ? out.value : `${file.replace(/\.acidcat\.json$/u, "")}.proto`;
      const lockPath = Option.isSome(lock) ? lock.value : `${outPath}.lock.json`;
      const optionsPath = nanopb
        ? outPath.endsWith(".proto")
          ? `${outPath.slice(0, -".proto".length)}.options`
          : `${outPath}.options`
        : undefined;
      const paths = [file, outPath, lockPath, ...(optionsPath === undefined ? [] : [optionsPath])].map((path) => resolve(path));
      if (new Set(paths).size !== paths.length) {
        yield* Console.error("Use distinct file paths for catalog, --out, --lock, and the nanopb .options file.");
        return yield* fail;
      }
      const fs = yield* FileSystem.FileSystem;
      const lockExists = yield* fs.exists(lockPath).pipe(Effect.orElseSucceed(() => false));
      let existingLock: ProtoLockfile | undefined;
      if (lockExists) {
        const lockText = yield* readText(lockPath);
        try {
          existingLock = parseProtoLockfile(lockText, lockPath);
        } catch (error) {
          if (!(error instanceof GenerateError)) throw error;
          yield* Console.error(`${file}: ${error.message}`);
          return yield* fail;
        }
      }
      let result: ReturnType<typeof generateProto>;
      try {
        result = generateProto(document, {
          ...(target.length === 0 ? {} : { targets: target }),
          lockfile: existingLock,
          packageName: Option.isSome(protoPackage) ? protoPackage.value : undefined,
          nanopb,
        });
      } catch (error) {
        if (!(error instanceof GenerateError)) throw error;
        yield* Console.error(`${file}: ${error.message}`);
        return yield* fail;
      }
      if (checkOnly) {
        const currentSchema = yield* readText(outPath);
        const currentLock = yield* readText(lockPath);
        const optionsStale =
          optionsPath !== undefined
          && result.optionsText !== undefined
          && (yield* readText(optionsPath)) !== result.optionsText;
        if (currentSchema !== result.schema || currentLock !== result.lockfileText || optionsStale) {
          yield* Console.error(`${outPath}: stale; run acid-cat generate --proto without --check`);
          return yield* fail;
        }
      } else {
        yield* writeText(outPath, result.schema, true);
        yield* writeText(lockPath, result.lockfileText, true);
        if (optionsPath !== undefined && result.optionsText !== undefined) {
          yield* writeText(optionsPath, result.optionsText, true);
        }
      }
      return;
    }
    if (selectedCore === "capnp") {
      const outPath = Option.isSome(out) ? out.value : `${file.replace(/\.acidcat\.json$/u, "")}.capnp`;
      const lockPath = Option.isSome(lock) ? lock.value : `${outPath}.lock.json`;
      if (Option.isSome(bindings) && [outPath, lockPath, file].some((path) => resolve(path) === resolve(bindings.value))) {
        yield* Console.error("Use a separate output file for --bindings.");
        return yield* fail;
      }
      const fs = yield* FileSystem.FileSystem;
      const lockExists = yield* fs.exists(lockPath).pipe(Effect.orElseSucceed(() => false));
      let existingLock: CapnpLockfile | undefined;
      if (lockExists) {
        const lockText = yield* readText(lockPath);
        try {
          existingLock = parseCapnpLockfile(lockText, lockPath);
        } catch (error) {
          if (!(error instanceof GenerateError)) throw error;
          yield* Console.error(`${file}: ${error.message}`);
          return yield* fail;
        }
      }
      let result: ReturnType<typeof generateCapnp>;
      try {
        result = generateCapnp(document, {
          ...(target.length === 0 ? {} : { targets: target }),
          lockfile: existingLock,
          acidcatImport: Option.isSome(acidcatImport) ? acidcatImport.value : undefined,
          messagesOnly,
        });
      } catch (error) {
        if (!(error instanceof GenerateError)) throw error;
        yield* Console.error(`${file}: ${error.message}`);
        return yield* fail;
      }
      if (checkOnly) {
        const currentSchema = yield* readText(outPath);
        const currentLock = yield* readText(lockPath);
        if (currentSchema !== result.schema || currentLock !== result.lockfileText) {
          yield* Console.error(`${outPath}: stale; run acid-cat generate --capnp without --check`);
          return yield* fail;
        }
      } else {
        yield* writeText(outPath, result.schema, true);
        yield* writeText(lockPath, result.lockfileText, true);
      }
      if (Option.isSome(bindings)) {
        let source: string;
        try {
          source = codecBindings(outPath, result);
        } catch (error) {
          yield* Console.error(`Cannot generate bindings with capnp compile: ${messageOf(error)}`);
          return yield* fail;
        }
        if (checkOnly) {
          if ((yield* readText(bindings.value)) !== source) {
            yield* Console.error(`${bindings.value}: stale; regenerate the Cap'n Proto bindings`);
            return yield* fail;
          }
        } else {
          yield* writeText(bindings.value, source, true);
        }
      }
      return;
    }
    if (Option.isNone(out)) {
      yield* Console.error("Missing required flag --out.");
      return yield* fail;
    }
    const outPath = out.value;
    let source: string;
    try {
      source = generate(document, selectedCore, target.length === 0 ? undefined : { targets: target });
    } catch (error) {
      if (!(error instanceof GenerateError)) throw error;
      yield* Console.error(`${file}: ${error.message}`);
      return yield* fail;
    }
    if (checkOnly) {
      if ((yield* readText(outPath)) === source) return;
      yield* Console.error(`${outPath}: stale; run acid-cat generate without --check`);
      return yield* fail;
    }
    yield* writeText(outPath, source, true);
  }, Effect.catchTag("UnreadableFile", reportUnreadable)),
).pipe(Command.withDescription("Write the declarations and types of a catalog for a core, Cap'n Proto, or Protobuf."));

const targetCommand = Command.make(
  "target",
  {
    file: Argument.String("catalog").pipe(Argument.withDescription("A catalog file")),
    target: Argument.String("target").pipe(Argument.withDescription("The name of a target in the catalog")),
  },
  Effect.fn(function* ({ file, target }) {
    const { document: catalog } = yield* readCatalog(file);
    if (!isCatalog(catalog)) {
      yield* Console.error(`${file}: error: the file is not a catalog; run \`acid-cat check ${file}\``);
      return yield* fail;
    }
    if (!Object.hasOwn(catalog.targets, target)) {
      yield* Console.error(`${file}: error: there is no target ${target}`);
      return yield* fail;
    }
    yield* Effect.sync(() => process.stdout.write(canonicalText(targetCatalog(catalog, target))));
  }, Effect.catchTag("UnreadableFile", reportUnreadable)),
).pipe(Command.withDescription("Print the catalog of one target."));

const url = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

const conformCommand = Command.make(
  "conform",
  {
    mcp: url("mcp", "The URL of the MCP server"),
    mcpHandshake: Flag.Boolean("mcp-handshake").pipe(
      Flag.withDescription("Check the initialize handshake of MCP revision 2025-11-25 through --mcp too"),
      Flag.withDefault(false),
    ),
    mcpStdio: url("mcp-stdio", "The command that starts the MCP server through standard input and output, for example \"node fixture-mcp-stdio.ts\""),
    corsCredentials: url("cors-credentials", "The base URL of the context fixtures with credentialed CORS"),
    mcpOAuth: url("mcp-oauth", "The URL of the protected MCP fixture with OAuth discovery"),
    mcpTextOnly: url("mcp-text-only", "The URL of an MCP server mounted with textOnly enabled"),
    mcpStdioTextOnly: url("mcp-stdio-text-only", "The command that starts the MCP stdio server with textOnly enabled"),
    mcpHeartbeatMs: Flag.Int("mcp-heartbeat-ms").pipe(
      Flag.withDescription("The default heartbeat interval of the MCP server, in milliseconds. The default is 15000"),
      Flag.optional,
    ),
    http: url("http", "The base URL of the HTTP API, before /capabilities"),
    capnp: url("capnp", "The address of the Cap'n Proto surface (capnp://host:port, unix:///path, or ws://host:port/path)"),
    capnpMode: url("capnp-mode", "Cap'n Proto bootstrap mode: direct or gate (default: direct)"),
    capnpToken: url("capnp-token", "Bearer token for Gate.authenticate when --capnp-mode=gate"),
    capnpBufferLimit: Flag.Int("capnp-buffer-limit").pipe(
      Flag.withDescription("Cap'n Proto server EventSink ring-buffer limit to test slow-client truncation"),
      Flag.optional,
    ),
    capnpZstd: Flag.Boolean("capnp-zstd").pipe(
      Flag.withDescription("Use stateless Zstandard framing on --capnp and verify wire compression and frame rejection"),
      Flag.withDefault(false),
    ),
    capnpZstdStream: Flag.Boolean("capnp-zstd-stream").pipe(
      Flag.withDescription("Use connection-scoped streaming Zstandard framing on --capnp and verify wire compression and frame rejection"),
      Flag.withDefault(false),
    ),
    capnpBindings: url("capnp-bindings", "Path to Cap'n Proto bindings JSON from acid-cat generate --capnp --bindings"),
    cli: url("cli", "The command that starts the command line, for example \"node fixture-cli.ts\""),
    webmcp: url("webmcp", "The URL of a web page that serves the app target. It runs in Chromium, through Playwright"),
    stopServer: url(
      "stop-server",
      "The command that starts a fresh server for each server-stop check, writes {\"http\":\"...\",\"mcp\":\"...\"} as one JSON line, and stops gracefully on SIGTERM or SIGINT",
    ),
    pollBuffer: Flag.Int("poll-buffer").pipe(
      Flag.withDescription("The number of occurrences that a poll lease of the deployment keeps, from 1 to 97. With it, conform tests a cursor older than the buffer"),
      Flag.optional,
    ),
    pollLeaseMcp: url("poll-lease-mcp", "The URL of an MCP server whose lease time is --poll-lease-ms. conform tests there that a lease with no poll ends"),
    pollLeaseMs: Flag.Int("poll-lease-ms").pipe(Flag.withDescription("The lease time of the MCP server of --poll-lease-mcp, in milliseconds, shorter than the deadline"), Flag.optional),
    webhookPrincipal: url(
      "webhook-principal",
      "Test webhook delivery through --mcp. The deployment gives this principal to a request with the header Authorization: Bearer <principal>",
    ),
    webhookCert: url("webhook-cert", "The PEM file of the certificate of the HTTPS receiver of the webhook tests. It must be valid for 127.0.0.1, and the deployment must trust it"),
    webhookKey: url("webhook-key", "The PEM file of the private key of --webhook-cert"),
    webhookOtherPrincipal: url("webhook-other-principal", "A second principal that the deployment gives to a request with Authorization: Bearer <principal>, for the check of the limit"),
    webhookMaxTtlMs: Flag.Int("webhook-max-ttl-ms").pipe(Flag.withDescription("The maximum lifetime of a webhook subscription in the deployment. The default is 3600000"), Flag.optional),
    webhookMinTtlMs: Flag.Int("webhook-min-ttl-ms").pipe(
      Flag.withDescription("The minimum lifetime of a webhook subscription in the deployment, shorter than the deadline. With it, conform tests that a subscription with no renewal ends"),
      Flag.optional,
    ),
    webhookMaxSubscriptions: Flag.Int("webhook-max-subscriptions").pipe(
      Flag.withDescription("The maximum number of webhook subscriptions of one principal in the deployment. With it, conform tests the limit"),
      Flag.optional,
    ),
    maximumBytes: Flag.Int("max-bytes").pipe(Flag.withDescription("The body limit of the remote surfaces"), Flag.withDefault(1_048_576)),
    allowedOrigin: url("allowed-origin", "An origin that the remote surfaces allow. With it, conform checks CORS preflight and response headers"),
    deadline: Flag.Int("deadline").pipe(
      Flag.withDescription("The time, in milliseconds, that each check has to settle. A check that does not settle in this time fails"),
      Flag.withDefault(DEADLINE),
    ),
    output,
  },
  Effect.fn(function* (options) {
    const value = (option: Option.Option<string>) => (Option.isSome(option) ? option.value : undefined);
    const words = (option: Option.Option<string>) => value(option)?.split(/\s+/).filter((word) => word !== "");
    const optionalInt = (option: Option.Option<number>) => (Option.isSome(option) ? option.value : undefined);
    const webhookOptions = [options.webhookPrincipal, options.webhookCert, options.webhookKey];
    const given = webhookOptions.filter(Option.isSome).length;
    if (given !== 0 && given !== 3) {
      yield* Console.error("Give --webhook-principal, --webhook-cert and --webhook-key together.");
      return yield* fail;
    }
    if (Option.isSome(options.pollLeaseMcp) !== Option.isSome(options.pollLeaseMs)) {
      yield* Console.error("Give --poll-lease-mcp and --poll-lease-ms together.");
      return yield* fail;
    }
    const settings = [Option.isSome(options.webhookOtherPrincipal), Option.isSome(options.webhookMaxTtlMs), Option.isSome(options.webhookMinTtlMs), Option.isSome(options.webhookMaxSubscriptions)];
    if (given === 0 && settings.includes(true)) {
      yield* Console.error("The other --webhook-* options need --webhook-principal, --webhook-cert and --webhook-key.");
      return yield* fail;
    }
    const webhook =
      Option.isSome(options.webhookPrincipal) && Option.isSome(options.webhookCert) && Option.isSome(options.webhookKey)
        ? {
            principal: options.webhookPrincipal.value,
            cert: yield* readText(options.webhookCert.value),
            key: yield* readText(options.webhookKey.value),
            otherPrincipal: value(options.webhookOtherPrincipal),
            maxTtlMs: optionalInt(options.webhookMaxTtlMs),
            minTtlMs: optionalInt(options.webhookMinTtlMs),
            maxSubscriptions: optionalInt(options.webhookMaxSubscriptions),
          }
        : undefined;
    const capnpModeRaw = value(options.capnpMode);
    if (capnpModeRaw !== undefined && capnpModeRaw !== "gate" && capnpModeRaw !== "direct") {
      yield* Console.error(`Invalid --capnp-mode value "${capnpModeRaw}": expected "direct" or "gate".`);
      return yield* fail;
    }
    if (options.capnpZstd && options.capnpZstdStream) {
      yield* Console.error("Select either --capnp-zstd or --capnp-zstd-stream, not both.");
      return yield* fail;
    }
    const capnpAddress = value(options.capnp);
    if ((options.capnpZstd || options.capnpZstdStream) && capnpAddress !== undefined && (capnpAddress.startsWith("ws://") || capnpAddress.startsWith("wss://"))) {
      yield* Console.error("Zstandard framing on --capnp requires a TCP or Unix stream, not WebSocket.");
      return yield* fail;
    }
    const mcpUrl = value(options.mcp);
    const capnpBindings = Option.isSome(options.capnpBindings) ? yield* readText(options.capnpBindings.value) : undefined;
    const capnpCompression = options.capnpZstd ? "zstd" : options.capnpZstdStream ? "zstd-stream" : undefined;
    const results = yield* Effect.promise(async () => {
      const { conform } = await import("@acid-cat/toolkit/conform");
      return conform({
        mcp: mcpUrl === undefined ? undefined : { url: mcpUrl, handshake: options.mcpHandshake },
        mcpStdio: words(options.mcpStdio),
        corsCredentials: value(options.corsCredentials),
        mcpOauth: value(options.mcpOAuth),
        mcpTextOnly: value(options.mcpTextOnly),
        mcpStdioTextOnly: words(options.mcpStdioTextOnly),
        mcpHeartbeatMs: optionalInt(options.mcpHeartbeatMs),
        http: value(options.http),
        capnp:
          capnpAddress === undefined
            ? undefined
            : {
                address: capnpAddress,
                mode: capnpModeRaw,
                token: value(options.capnpToken),
                bufferLimit: optionalInt(options.capnpBufferLimit),
                compression: capnpCompression,
              },
        capnpBindings,
        cli: words(options.cli),
        webmcp: value(options.webmcp),
        stopServer: words(options.stopServer),
        pollBuffer: optionalInt(options.pollBuffer),
        pollLease: Option.isSome(options.pollLeaseMcp) && Option.isSome(options.pollLeaseMs) ? { mcp: options.pollLeaseMcp.value, ms: options.pollLeaseMs.value } : undefined,
        webhook,
        maxBytes: options.maximumBytes,
        allowedOrigin: value(options.allowedOrigin),
        deadline: options.deadline,
      });
    });
    if (results.length === 0) {
      yield* Console.error("Give at least one surface: --mcp, --mcp-oauth, --cors-credentials, --mcp-stdio, --mcp-text-only, --mcp-stdio-text-only, --http, --capnp, --cli, --webmcp or --stop-server.");
      return yield* fail;
    }
    const failed = results.filter((result) => !result.passed).length;
    const warnings = results.filter((result) => result.warning === true).length;
    if (options.output === "json") {
      yield* printJson({ passed: results.length - failed, failed, warnings, checks: results });
      if (failed > 0) return yield* fail;
      return;
    }
    for (const result of results) {
      yield* Console.log(`${result.warning === true ? "!" : result.passed ? "✓" : "✗"} ${result.surface}: ${result.name} (${result.rule})${result.detail ? `\n    ${result.detail}` : ""}`);
    }
    yield* Console.log(`\n${results.length - failed} passed, ${failed} failed${warnings === 0 ? "" : `, ${warnings} with a warning`}.`);
    if (failed > 0) return yield* fail;
  }, Effect.catchTag("UnreadableFile", reportUnreadable)),
).pipe(Command.withDescription("Test a running implementation of the conformance fixture through its surfaces."));

const acidCat = Command.make("acid-cat").pipe(
  Command.withDescription("Check and format AcidCat catalogs, print the catalog of a target, and test implementations."),
  Command.withSubcommands([checkCommand, formatCommand, generateCommand, targetCommand, conformCommand]),
);

// Package runners, such as `pnpm` and `npx`, pass a `--` before the arguments of the program.
const args = process.argv.slice(2);
const programArguments = args[0] === "--" ? args.slice(1) : args;

const cliLayer = Layer.provideMerge(
  NodeChildProcessSpawner.layer,
  Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, NodeStdio.layer, NodeTerminal.layer),
);

Command.runWith(acidCat, { version: packageJson.version })(programArguments).pipe(Effect.provide(cliLayer), NodeRuntime.runMain);
