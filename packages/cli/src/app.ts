import { basename, dirname, resolve } from "node:path";

import { canonicalText } from "@acid-cat/catalog";
import { codecBindings } from "@acid-cat/toolkit/capnp-bindings";
import { check, isCatalog, targetCatalog } from "@acid-cat/toolkit/catalog";
import { parseJson } from "@acid-cat/toolkit/conform-primitives";
import {
  generate,
  generateBlood,
  generateCapnp,
  generateGo,
  generateProto,
  GenerateError,
  isGoPackageName,
  parseCapnpLockfile,
  parseProtoLockfile,
} from "@acid-cat/toolkit/generate";
import * as App from "@acid-cat/core-effect/App";
import * as Capability from "@acid-cat/core-effect/Capability";
import type * as Cli from "@acid-cat/core-effect/Cli";
import * as Session from "@acid-cat/core-effect/Session";
import * as Verdict from "@acid-cat/core-effect/Verdict";
import { Effect, FileSystem } from "effect";

import * as catalog from "../acidcatgen/catalog.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const words = (value: string | undefined): readonly string[] | undefined => value?.split(/\s+/u).filter((word) => word !== "");
const targetsOf = (target: readonly string[] | undefined) => (target !== undefined && target.length > 0 ? { targets: target } : {});
const goPackageFromOut = (out: string): string | undefined => {
  const dir = basename(dirname(out));
  return isGoPackageName(dir) ? dir : undefined;
};

const readText = Effect.fn(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(
    Effect.mapError((error) => catalog.FailureUnreadableFile.make({ file, reason: `the file cannot be read: ${error.message}` })),
  );
});

const writeText = Effect.fn(function* (file: string, content: string, createParent = false) {
  const fs = yield* FileSystem.FileSystem;
  const fail = Effect.mapError((error: { readonly message: string }) =>
    catalog.FailureUnwritableFile.make({ file, reason: `the file cannot be written: ${error.message}` }),
  );
  const parent = createParent ? dirname(file) : "";
  if (parent !== "" && parent !== ".") yield* fs.makeDirectory(parent, { recursive: true }).pipe(fail);
  yield* fs.writeFileString(file, content).pipe(fail);
});

const readCatalog = Effect.fn(function* (file: string) {
  const text = yield* readText(file);
  const document = yield* Effect.try({
    try: () => parseJson(text),
    catch: (error) => catalog.FailureUnreadableFile.make({ file, reason: `the file is not JSON: ${messageOf(error)}` }),
  });
  return { text, document };
});

const readValidCatalog = Effect.fn(function* (file: string) {
  const { document } = yield* readCatalog(file);
  const { errors } = check(document);
  if (errors.length > 0 || !isCatalog(document)) return yield* Effect.fail(catalog.FailureInvalidCatalog.make({ file, errors }));
  return document;
});

const tryGenerate = <A>(file: string, fn: () => A) =>
  Effect.try({
    try: fn,
    catch: (error) => {
      if (!(error instanceof GenerateError)) throw error;
      return catalog.FailureGenerateFailed.make({ file, reason: error.message });
    },
  });

const readOptionalLock = Effect.fn(function* <A>(lockPath: string, file: string, parse: (text: string, path: string) => A) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(lockPath).pipe(Effect.orElseSucceed(() => false)))) return undefined;
  const lockText = yield* readText(lockPath);
  return yield* tryGenerate(file, () => parse(lockText, lockPath));
});

const syncOutputs = Effect.fn(function* (
  files: readonly (readonly [path: string, content: string])[],
  checkOnly: boolean,
  staleFile: string,
  staleReason: string,
) {
  if (checkOnly) {
    let stale = false;
    for (const [path, expected] of files) {
      if ((yield* readText(path)) !== expected) stale = true;
    }
    if (stale) return yield* Effect.fail(catalog.FailureStaleFile.make({ file: staleFile, reason: staleReason }));
    return;
  }
  for (const [path, content] of files) yield* writeText(path, content, true);
});

const schemaPaths = (file: string, out: string | undefined, lock: string | undefined, ext: string) => {
  const outPath = out ?? `${file.replace(/\.acidcat\.json$/u, "")}.${ext}`;
  return { outPath, lockPath: lock ?? `${outPath}.lock.json` };
};

const catalogCheck = Capability.make({
  ...catalog.catalogCheck,
  run: Effect.fn(function* ({ catalog: files, strict = false }) {
    let failed = false;
    const reports: catalog.CatalogReport[] = [];
    for (const file of files) {
      const report = yield* readCatalog(file).pipe(
        Effect.map(({ text, document }) => check(document, text)),
        Effect.catchTag("UnreadableFile", (error) => Effect.succeed({ errors: [error.reason], warnings: [] })),
      );
      reports.push({ file, errors: report.errors, warnings: report.warnings });
      failed ||= report.errors.length > 0 || (strict && report.warnings.length > 0);
    }
    const output = { conforms: !failed, catalogs: reports };
    return failed ? Verdict.negative(output) : output;
  }),
});

const catalogFormatPrint = Capability.make({
  ...catalog.catalogFormatPrint,
  run: Effect.fn(function* ({ catalog: files }) {
    const chunks: string[] = [];
    for (const file of files) chunks.push(canonicalText((yield* readCatalog(file)).document));
    return chunks.join("");
  }),
});

const catalogFormatWrite = Capability.make({
  ...catalog.catalogFormatWrite,
  run: Effect.fn(function* ({ catalog: files }) {
    for (const file of files) yield* writeText(file, canonicalText((yield* readCatalog(file)).document));
    return null;
  }),
});

const catalogCodeGenerate = Capability.make({
  ...catalog.catalogCodeGenerate,
  run: Effect.fn(function* ({ catalog: file, core, out, target, namespace, check: checkOnly = false }) {
    const document = yield* readValidCatalog(file);
    const targets = target !== undefined && target.length > 0 ? { targets: target } : undefined;
    const source = yield* tryGenerate(file, () =>
      core === "go"
        ? generateGo(document, { ...targets, packageName: goPackageFromOut(out) })
        : core === "blood"
          ? generateBlood(document, { ...targets, namespace })
          : generate(document, core, targets),
    );
    yield* syncOutputs([[out, source]], checkOnly, out, `stale; run acid-cat generate ${core} without --check`);
    return null;
  }),
});

const catalogCapnpGenerate = Capability.make({
  ...catalog.catalogCapnpGenerate,
  run: Effect.fn(function* ({ catalog: file, out, lock, bindings, acidcatImport, messagesOnly = false, target, check: checkOnly = false }) {
    const document = yield* readValidCatalog(file);
    const { outPath, lockPath } = schemaPaths(file, out, lock, "capnp");
    if (bindings !== undefined && [outPath, lockPath, file].some((path) => resolve(path) === resolve(bindings))) {
      return yield* Effect.fail(new Session.CallFailed({ kind: "invalid-input", message: "Use a separate output file for --bindings." }));
    }
    const lockfile = yield* readOptionalLock(lockPath, file, parseCapnpLockfile);
    const result = yield* tryGenerate(file, () => generateCapnp(document, { ...targetsOf(target), lockfile, acidcatImport, messagesOnly }));
    yield* syncOutputs([[outPath, result.schema], [lockPath, result.lockfileText]], checkOnly, outPath, "stale; run acid-cat generate capnp without --check");
    if (bindings !== undefined) {
      const source = yield* Effect.try({
        try: () => codecBindings(outPath, result),
        catch: (error) => catalog.FailureGenerateFailed.make({ file: bindings, reason: `Cannot generate bindings with capnp compile: ${messageOf(error)}` }),
      });
      yield* syncOutputs([[bindings, source]], checkOnly, bindings, "stale; regenerate the Cap'n Proto bindings");
    }
    return null;
  }),
});

const catalogProtoGenerate = Capability.make({
  ...catalog.catalogProtoGenerate,
  run: Effect.fn(function* ({ catalog: file, out, lock, protoPackage, nanopb = false, target, check: checkOnly = false }) {
    const document = yield* readValidCatalog(file);
    const { outPath, lockPath } = schemaPaths(file, out, lock, "proto");
    const optionsPath = nanopb ? `${outPath.endsWith(".proto") ? outPath.slice(0, -".proto".length) : outPath}.options` : undefined;
    const paths = [file, outPath, lockPath, ...(optionsPath === undefined ? [] : [optionsPath])].map((path) => resolve(path));
    if (new Set(paths).size !== paths.length) {
      return yield* Effect.fail(new Session.CallFailed({ kind: "invalid-input", message: "Use distinct file paths for catalog, --out, --lock, and the nanopb .options file." }));
    }
    const lockfile = yield* readOptionalLock(lockPath, file, parseProtoLockfile);
    const result = yield* tryGenerate(file, () => generateProto(document, { ...targetsOf(target), lockfile, packageName: protoPackage, nanopb }));
    const outputs: (readonly [string, string])[] = [
      [outPath, result.schema],
      [lockPath, result.lockfileText],
      ...(optionsPath !== undefined && result.optionsText !== undefined ? [[optionsPath, result.optionsText] as const] : []),
    ];
    yield* syncOutputs(outputs, checkOnly, outPath, "stale; run acid-cat generate proto without --check");
    return null;
  }),
});

const catalogTarget = Capability.make({
  ...catalog.catalogTarget,
  run: Effect.fn(function* ({ catalog: file, target }) {
    const { document } = yield* readCatalog(file);
    if (!isCatalog(document)) {
      const { errors } = check(document);
      return yield* Effect.fail(catalog.FailureInvalidCatalog.make({
        file,
        errors: errors.length > 0 ? errors : [`the file is not a catalog; run \`acid-cat check ${file}\``],
      }));
    }
    if (!Object.hasOwn(document.targets, target)) return yield* Effect.fail(catalog.FailureUnknownTarget.make({ file, target }));
    return canonicalText(targetCatalog(document, target));
  }),
});

const implementationConform = Capability.make({
  ...catalog.implementationConform,
  run: Effect.fn(function* (input) {
    const webhook =
      input.webhook === undefined
        ? undefined
        : { ...input.webhook, cert: yield* readText(input.webhook.cert), key: yield* readText(input.webhook.key) };
    const capnpBindings = input.capnpBindings === undefined ? undefined : yield* readText(input.capnpBindings);
    const controller = new AbortController();
    const running = import("@acid-cat/toolkit/conform").then(({ conform }) =>
      conform({
        ...input,
        mcpStdio: words(input.mcpStdio),
        mcpStdioTextOnly: words(input.mcpStdioTextOnly),
        cli: words(input.cli),
        cliTargets: words(input.cliTargets),
        stopServer: words(input.stopServer),
        capnpBindings,
        webhook,
        signal: controller.signal,
      }),
    );
    const results = yield* Effect.promise(() => running).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => controller.abort()).pipe(Effect.andThen(Effect.promise(() => running.catch(() => undefined)))),
      ),
    );
    const checks: catalog.ConformanceCheck[] = results.map((entry) => ({
      surface: entry.surface,
      name: entry.name,
      rule: entry.rule,
      passed: entry.passed,
      ...(entry.warning === undefined ? {} : { warning: entry.warning }),
      ...(entry.detail === undefined ? {} : { detail: entry.detail }),
    }));
    const failed = checks.filter((entry) => !entry.passed).length;
    const warnings = checks.filter((entry) => entry.warning === true).length;
    const output = { passed: checks.length - failed, failed, warnings, checks };
    return failed > 0 ? Verdict.negative(output) : output;
  }),
});

export const acidCatApp = App.make({
  ...catalog.application,
  capabilities: [
    catalogCapnpGenerate,
    catalogCheck,
    catalogCodeGenerate,
    catalogFormatPrint,
    catalogFormatWrite,
    catalogProtoGenerate,
    catalogTarget,
    implementationConform,
  ],
});

const formatFileError = ({ file, reason }: { readonly file: string; readonly reason: string }, ui: Cli.Ui) =>
  `${file}: ${ui.error("error")}: ${reason}`;
const formatInvalidCatalog = ({ file, errors }: { readonly file: string; readonly errors: readonly string[] }, ui: Cli.Ui) =>
  errors.map((error) => `${file}: ${ui.error("error")}: ${error}`).join("\n");
const formatUnknownTarget = ({ file, target }: { readonly file: string; readonly target: string }, ui: Cli.Ui) =>
  `${file}: ${ui.error("error")}: there is no target ${target}`;

export const acidCatOutput: Cli.Output = {
  default: "auto",
  flags: [
    { names: ["--output"], values: { human: "human", json: "json" } },
    { names: ["--json"], form: "json" },
  ],
  formats: [
    App.format(catalogCheck, ({ conforms, catalogs }, ui) => {
      const lines: string[] = [];
      for (const { file, errors, warnings } of catalogs) {
        for (const error of errors) lines.push(`${file}: ${ui.error("error")}: ${error}`);
        for (const warning of warnings) lines.push(`${file}: ${ui.warn("warning")}: ${warning}`);
      }
      if (conforms) lines.push(ui.ok(catalogs.length === 1 ? "The catalog conforms." : "Every catalog conforms."));
      return lines.join("\n");
    }),
    App.format(implementationConform, ({ passed, failed, warnings, checks }, ui) => {
      const lines = checks.map((entry) => {
        const mark = entry.warning === true ? ui.warn("!") : entry.passed ? ui.ok("✓") : ui.error("✗");
        return `${mark} ${entry.surface}: ${entry.name} (${entry.rule})${entry.detail ? `\n    ${entry.detail}` : ""}`;
      });
      lines.push(`\n${passed} passed, ${failed} failed${warnings === 0 ? "" : `, ${warnings} with a warning`}.`);
      return lines.join("\n");
    }),
    App.formatFailure(catalog.FailureUnreadableFile, formatFileError),
    App.formatFailure(catalog.FailureUnwritableFile, formatFileError),
    App.formatFailure(catalog.FailureInvalidCatalog, formatInvalidCatalog),
    App.formatFailure(catalog.FailureGenerateFailed, formatFileError),
    App.formatFailure(catalog.FailureStaleFile, formatFileError),
    App.formatFailure(catalog.FailureUnknownTarget, formatUnknownTarget),
  ],
};
