import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { gzipSync } from "node:zlib";
import { check, generate, isCatalog } from "@acid-cat/cli";
import { buildSync, transformSync } from "esbuild";
import { fixture } from "./fixture.ts";

const root = resolve(import.meta.dirname, "../../..");
const example = join(root, "examples/aircon");
const canonical = fixture();
const catalog: unknown = JSON.parse(canonical);
assert(isCatalog(catalog));
assert.deepEqual(check(catalog, canonical).errors, []);
const input = JSON.stringify({ where: [{ field: "year", op: "=", values: [2026] }] });

function object(text: string) {
  const value: unknown = JSON.parse(text);
  assert(value && typeof value === "object");
  return value;
}

async function requests(url: string) {
  const headers = { "Content-Type": "application/json" };
  const version = "2026-07-28";
  const method = "tools/list";
  const params = { _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "bench", version: "1" } } };
  const response = await fetch(url + "/mcp", {
    method: "POST", headers: { ...headers, Accept: "application/json, text/event-stream", "Mcp-Method": method, "MCP-Protocol-Version": version },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  const rpc = object(text);
  assert("result" in rpc && rpc.result && typeof rpc.result === "object" && "tools" in rpc.result &&
    Array.isArray(rpc.result.tools) && rpc.result.tools.length === 90, text.slice(0, 250));
  const samples = [];
  for (let i = -20; i < 200; i++) {
    const start = performance.now();
    const result = await fetch(url + "/capabilities/plot0.list", { method: "POST", headers, body: input });
    const body = await result.text();
    const elapsed = performance.now() - start;
    const outcome = object(body);
    assert(result.ok && "ok" in outcome && outcome.ok === true, body);
    if (i >= 0) samples.push(elapsed);
  }
  return {
    toolsBytes: Buffer.byteLength(text),
    requestsPerSecond: 1000 * samples.length / samples.reduce((a, b) => a + b),
    p99Ms: samples.sort((a, b) => a - b)[197],
  };
}

async function run(cwd: string, command: string, args: string[]) {
  const child = spawn(command, [...args, input], { cwd, stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(child, "close");
  try {
    const lines = createInterface({ input: child.stdout });
    for await (const line of lines) {
      const data = object(line);
      assert("url" in data && typeof data.url === "string");
      assert("renderMs" in data && "sessionUs" in data && "whereUs" in data);
      assert("initMs" in data && typeof data.initMs === "number" && "firstCallMs" in data && typeof data.firstCallMs === "number");
      const { initMs, firstCallMs, renderMs, sessionUs, whereUs } = data;
      assert(typeof renderMs === "number" && typeof sessionUs === "number" && typeof whereUs === "number");
      const rendered = readFileSync(join(cwd, "rendered.json"), "utf8");
      assert(rendered === canonical, command + " changed the catalog");
      return { initMs, firstCallMs, renderMs, renderBytes: Buffer.byteLength(rendered), sessionUs, whereUs, ...await requests(data.url) };
    }
    throw new Error(command + " exited before serving");
  } finally {
    child.stdin.end();
    const status: unknown = (await closed)[0];
    assert.equal(status, 0);
  }
}

function copy(cwd: string, from: string, to = from) {
  copyFileSync(join(import.meta.dirname, from.endsWith(".mjs") ? from + ".txt" : from), join(cwd, to));
}

async function javascript(cwd: string, core: string, source: string) {
  writeFileSync(join(cwd, "generated.ts"), source);
  copy(cwd, core + ".mjs", "adapter.mjs");
  copy(cwd, "driver.mjs");
  copy(cwd, "cold.mjs");
  for (const [entry, output] of [["generated.ts", "bundle.mjs"], ["driver.mjs", "server.mjs"]] as const) {
    buildSync({
      absWorkingDir: cwd, entryPoints: [entry], outfile: output, nodePaths: [join(example, "node_modules")],
      platform: "node", format: "esm", bundle: true, minify: true,
      banner: { js: 'import { createRequire } from "node:module";const require = createRequire(import.meta.url);' },
    });
  }
  const samples = Array.from({ length: 7 }, () =>
    execFileSync(process.execPath, ["--expose-gc", "cold.mjs"], { cwd, encoding: "utf8" }).trim().split(" ").map(Number));
  const median = (index: number) => samples.map((row) => row[index] ?? NaN).sort((a, b) => a - b)[3];
  const min = transformSync(source, { loader: "ts", minify: true, format: "esm" }).code;
  return { minBytes: Buffer.byteLength(min), minGzipBytes: gzipSync(min).length,
    coldMs: median(0), heapKiB: median(1), ...await run(cwd, process.execPath, ["server.mjs"]) };
}

async function native(cwd: string, core: string, source: string) {
  const go = core === "go";
  for (const file of go ? ["go.mod", "go.sum"] : ["Cargo.toml", "Cargo.lock"]) {
    copyFileSync(join(example, "core-" + core, file), join(cwd, file));
  }
  const folder = join(cwd, go ? "catalog" : "src");
  mkdirSync(folder);
  const binary = go ? "./driver" : "./target/debug/aircon";
  const compile = (args: string[]) => execFileSync(go ? "go" : "cargo", args, { cwd, stdio: "inherit" });
  const cargo = ["build", "--locked", "--quiet"];
  if (go) {
    compile(["build", "github.com/Hebilicious/acidcat/packages/core-go/httpapi", "github.com/Hebilicious/acidcat/packages/core-go/mcp"]);
    copy(cwd, "main.go.txt", "main.go");
    writeFileSync(join(folder, "generated.go"), source);
  } else {
    writeFileSync(join(folder, "main.rs"), "fn main() {}");
    compile(cargo);
    copy(folder, "main.rs.txt", "main.rs");
    writeFileSync(join(folder, "catalog.rs"), source);
  }
  const start = performance.now();
  compile(go ? ["build", "-gcflags=github.com/Hebilicious/acidcat/examples/aircon/core-go/...=-D=" + cwd, "-o", binary, "."] : cargo);
  const compileMs = performance.now() - start;
  return { compileMs, binaryBytes: statSync(join(cwd, binary)).size, ...await run(cwd, binary, []) };
}

function capnp(cwd: string) {
  writeFileSync(join(cwd, "seed.json"), canonical);
  const start = performance.now();
  execFileSync(process.execPath, [
    join(root, "packages/cli/src/main.ts"), "generate", "seed.json", "--capnp",
    "--out", "seed.capnp", "--bindings", "seed.bindings.json",
  ], { cwd });
  return {
    core: "capnp", buildMs: performance.now() - start,
    schemaBytes: statSync(join(cwd, "seed.capnp")).size,
    bindingsBytes: statSync(join(cwd, "seed.bindings.json")).size,
  };
}

const tmp = join(root, ".tmp");
mkdirSync(tmp, { recursive: true });
const work = mkdtempSync(join(tmp, "cores-"));
const rows = [];
try {
  for (const core of ["ts", "effect", "go", "rust"] as const) {
    const cwd = join(work, core);
    mkdirSync(cwd);
    const source = generate(catalog, core);
    const metrics = core === "ts" || core === "effect" ? await javascript(cwd, core, source) : await native(cwd, core, source);
    rows.push({ core, loc: source.trimEnd().split("\n").length, rawBytes: Buffer.byteLength(source), gzipBytes: gzipSync(source).length, ...metrics });
  }
  if (process.argv.includes("--capnp")) rows.push(capnp(work));
} finally {
  rmSync(work, { recursive: true, force: true });
}
const report = JSON.stringify(rows, (_, value: unknown) => typeof value === "number" ? Number(value.toFixed(6)) : value, 2);
const keys = new Set(rows.flatMap((row) => Object.keys(row)));
const table = ["| Metric | " + rows.map(({ core }) => core).join(" | ") + " |", "| --- |" + " ---: |".repeat(rows.length)];
for (const key of keys) {
  if (key === "core") continue;
  const values = rows.map((row) => Object.entries(row).find(([name]) => name === key)?.[1] ?? "—");
  table.push("| " + key + " | " + values.map((v) => typeof v === "number" ? Number(v.toFixed(6)) : v).join(" | ") + " |");
}
mkdirSync(".out", { recursive: true });
writeFileSync(".out/cores.json", report + "\n");
writeFileSync(".out/cores.md", table.join("\n") + "\n");
console.log(report + "\n\n" + table.join("\n"));
