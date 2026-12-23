import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readSkill, serve } from "@acid-cat/core-ts/node";
import type { Served } from "@acid-cat/core-ts/node";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { chromium } from "playwright";
import type { Page } from "playwright";
import { builtCatalog, catalogPath } from "../src/lib/agent/write-catalog.ts";
import { readPublishedPackages } from "../src/lib/packages.ts";
import { siteUrl } from "../src/lib/social.ts";
import { checkAdvertised } from "../scripts/advertised.ts";
import { builtPages, dist, serveDist } from "./static-server.ts";
import type { StaticServer } from "./static-server.ts";

let assets: StaticServer | undefined;
let worker: Served | undefined;
let origin = "";

before(async () => {
  const files = await serveDist();
  assets = files;
  const fromDist = (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    return fetch(`${files.origin}${url.pathname}`, { method: request.method });
  };
  const entry: unknown = await import(new URL("../.cloudflare/output/v1/workers/default/bundle/index.js", import.meta.url).href);
  if (!isWorkerModule(entry)) throw new Error("The Worker of the build has no fetch handler.");
  worker = await serve((request) => entry.default.fetch(request, { ASSETS: { fetch: fromDist } }, undefined), { port: 0 });
  origin = worker.url;
});

after(async () => {
  await worker?.close();
  await assets?.close();
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

type WorkerFetch = (request: Request, env: object, ctx: undefined) => Promise<Response>;

const isWorkerModule = (value: unknown): value is { readonly default: { readonly fetch: WorkerFetch } } =>
  isRecord(value) && isRecord(value["default"]) && typeof value["default"]["fetch"] === "function";

const pagePaths = (content: unknown): string[] => {
  if (!isRecord(content) || !Array.isArray(content["pages"])) throw new Error("content.json has no pages.");
  return content["pages"].map((page: unknown) => (isRecord(page) && typeof page["path"] === "string" ? page["path"] : ""));
};

const publishedNames = async (): Promise<string[]> => (await readPublishedPackages(new URL("../../", import.meta.url).pathname)).map((entry) => entry.name);

const packageNames = (value: unknown): string[] => {
  if (!isRecord(value) || !Array.isArray(value["packages"])) throw new Error("The outcome has no packages.");
  return value["packages"].map((entry: unknown) => (isRecord(entry) && typeof entry["name"] === "string" ? entry["name"] : ""));
};

const getJson = async (path: string): Promise<{ response: Response; body: Record<string, unknown> }> => {
  const response = await fetch(`${origin}${path}`);
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error(`${path} is not a JSON object.`);
  return { response, body };
};

test("the catalog of the site is the catalog that its built Worker serves", async () => {
  assert.equal(await readFile(catalogPath, "utf8"), await builtCatalog());
});

test("each page has a Markdown version, and the content of the app lists each page", async () => {
  const paths = pagePaths(JSON.parse(await readFile(join(dist, "content.json"), "utf8")));
  const pages = (await builtPages()).filter((file) => !file.endsWith("404.html"));
  assert.equal(paths.length, pages.length);
  for (const file of pages) {
    const markdown = await readFile(file.replace(/index\.html$/, "index.md"), "utf8");
    assert.match(markdown, /^# \S/, `${file} has a Markdown version with a title`);
  }
  const tabs = await readFile(join(dist, "docs/quick-start/index.md"), "utf8");
  for (const language of ["**TypeScript**", "**Python**", "**Go**", "**Rust**", "**Blood**", "**Pkl**"]) assert.ok(tabs.includes(language), `the Markdown of a page keeps the tab ${language}`);
  const catalog = await readFile(join(dist, "examples/catalog/index.md"), "utf8");
  assert.ok(catalog.includes("`pkl eval aircon.pkl --output-path aircon.acidcat.json` `acid-cat format write aircon.acidcat.json`"), "the Markdown of a table cell keeps each command apart");
  const llms = await readFile(join(dist, "llms.txt"), "utf8");
  assert.match(llms, /^# AcidCat/);
  const home = await readFile(new URL("../src/lib/agent/home.md", import.meta.url), "utf8");
  assert.ok((await readFile(join(dist, "index.md"), "utf8")).endsWith(home), "the Markdown of the homepage is home.md");
  const introduction = home.split("\n## ")[0] ?? "";
  assert.ok(llms.includes(introduction) && !llms.includes("## Read more"), "the summary of llms.txt is home.md up to its first ## heading");
  for (const path of paths.filter((path) => path !== "/")) assert.ok(llms.includes(`(${siteUrl}${path}index.md)`), `llms.txt links ${path}`);
});

test("the agent skills index gives the digest of each archive, and the archive holds each file of the skill", async () => {
  const index: unknown = JSON.parse(await readFile(join(dist, ".well-known/agent-skills/index.json"), "utf8"));
  assert.ok(isRecord(index) && Array.isArray(index["skills"]));
  const skill: unknown = index["skills"][0];
  assert.ok(isRecord(skill) && typeof skill["url"] === "string");
  const archive = await readFile(join(dist, skill["url"]));
  assert.equal(skill["digest"], `sha256:${createHash("sha256").update(archive).digest("hex")}`);
  const skillDirectory = new URL("../../skills/acid-cat/", import.meta.url).pathname;
  const files = (await readdir(skillDirectory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(skillDirectory.length)).sort();
  const listed = execFileSync("tar", ["-tzf", join(dist, skill["url"])], { encoding: "utf8" }).split("\n").filter((name) => name !== "").sort();
  assert.deepEqual(listed, files);
  for (const name of files) assert.deepEqual(execFileSync("tar", ["-xzOf", join(dist, skill["url"]), name]), await readFile(join(skillDirectory, name)), `the archive holds the bytes of ${name}`);
});

test("a page answers with Markdown to a client that prefers it, and with HTML and links to a browser", async () => {
  const markdown = await fetch(`${origin}/docs/quick-start/`, { headers: { Accept: "text/markdown" } });
  assert.equal(markdown.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(markdown.headers.get("Vary"), "Accept");
  assert.match(await markdown.text(), /^# Quick start\n/);

  const html = await fetch(`${origin}/`, { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
  assert.equal(html.headers.get("Content-Type"), "text/html");
  assert.equal(html.headers.get("Vary"), "Accept");
  const links = html.headers.get("Link") ?? "";
  for (const relation of ['rel="api-catalog"', 'rel="service-desc"', 'rel="service-doc"', 'rel="describedby"', '</index.md>; rel="alternate"; type="text/markdown"']) {
    assert.ok(links.includes(relation), `the Link header has ${relation}`);
  }

  const notFound = await fetch(`${origin}/404`);
  assert.equal(notFound.status, 200);
  assert.doesNotMatch(notFound.headers.get("Link") ?? "", /rel="alternate"/, "the 404 page has no Markdown version to link");

  for (const accept of ["text/html", "text/markdown"]) {
    const missing = await fetch(`${origin}/docs/no-such-page/`, { headers: { Accept: accept } });
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("Link"), null, `a missing page has no Link header for ${accept}`);
  }
});

test("the well-known documents point at the MCP server and the HTTP API of the site", async () => {
  const catalog = await getJson("/.well-known/api-catalog");
  assert.equal(catalog.response.headers.get("Content-Type"), "application/linkset+json");
  assert.deepEqual(
    Array.isArray(catalog.body["linkset"]) ? catalog.body["linkset"].map((entry: unknown) => (isRecord(entry) ? entry["anchor"] : undefined)) : [],
    [`${origin}/api`, `${origin}/mcp`],
  );

  const ai = await getJson("/.well-known/ai-catalog.json");
  assert.equal(ai.response.headers.get("Access-Control-Allow-Origin"), "*");
  const entries = Array.isArray(ai.body["entries"]) ? ai.body["entries"] : [];
  assert.ok(entries.length > 0 && entries.every((entry: unknown) => isRecord(entry) && ("url" in entry) !== ("data" in entry)), "each entry has exactly one of url and data");
  assert.ok(isRecord(ai.body["host"]) && ai.body["host"]["identifier"] === origin, "the host identifier is the origin of the site");
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry["url"] !== "string" || typeof entry["type"] !== "string") throw new Error("An entry has no url or type.");
    const artifact = await fetch(entry["url"]);
    await artifact.body?.cancel();
    assert.ok((artifact.headers.get("Content-Type") ?? "").startsWith(entry["type"]), `${entry["url"]} is served as ${entry["type"]}`);
  }

  const wellKnown = await getJson("/.well-known/mcp/server-card.json");
  const card = await getJson("/mcp/server-card");
  assert.deepEqual(wellKnown.body, card.body);
});

test("each URL that the documents for agents and the Link header list answers with the type that it needs", async () => {
  const results = await checkAdvertised(origin, (input, init) => fetch(input, init));
  assert.ok(results.some((result) => result.path === "/api") && results.some((result) => result.path.endsWith(".tar.gz")) && results.some((result) => result.path.endsWith("index.md")));
  assert.deepEqual(
    results.filter((result) => result.problem !== undefined).map((result) => `${result.path}: ${result.problem}`),
    [],
  );
});

test("an MCP client lists and calls the tools of the site", async () => {
  const client = new Client({ name: "site-test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["site.packages.list", "site.pages.list", "site.pages.read", "site.pages.search"]);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true));

  const found = await client.callTool({ name: "site.pages.search", arguments: { query: "server card", limit: 3 } });
  assert.match(JSON.stringify(found.structuredContent), /\/spec\/surfaces\/mcp\//);
  const missing = await client.callTool({ name: "site.pages.read", arguments: { path: "/no/such/page/" } });
  assert.equal(missing.isError, true);
  const listed = await client.callTool({ name: "site.packages.list", arguments: {} });
  assert.deepEqual(packageNames(listed.structuredContent), await publishedNames());
  await client.close();
});

test("the MCP server serves the skill acid-cat with the files of the skill", async () => {
  const { files } = await readSkill(new URL("../../skills/acid-cat/", import.meta.url));
  const client = new Client({ name: "site-test", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
  const skills = new SkillsClient(client);
  const { skills: listed } = await skills.list();
  assert.deepEqual(listed.map((skill) => skill.frontmatter.name), ["acid-cat"]);
  const [skill] = listed;
  assert.ok(skill !== undefined && skill.resources !== "dynamic");
  const prefix = "skill://acid-cat/";
  const byPath = (left: readonly [string, ...unknown[]], right: readonly [string, ...unknown[]]): number => (left[0] < right[0] ? -1 : 1);
  assert.deepEqual(
    skill.resources.map((resource) => [resource.uri.slice(prefix.length), resource.digest, resource.size] as const).sort(byPath),
    Object.entries(files).map(([path, bytes]) => [path, `sha256:${createHash("sha256").update(bytes).digest("hex")}`, bytes.length] as const).sort(byPath),
  );
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual((await skills.read(skill, path)).bytes, bytes, `resources/read gives the bytes of ${path}`);
  await client.close();
});

test("the HTTP API reads a page and lists the packages", async () => {
  const response = await fetch(`${origin}/api/capabilities/site.pages.read`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "/spec/catalog/" }) });
  const outcome: unknown = await response.json();
  assert.ok(isRecord(outcome) && outcome["ok"] === true && isRecord(outcome["value"]));
  assert.equal(outcome["value"]["title"], "Catalog");
  const listed: unknown = await (await fetch(`${origin}/api/capabilities/site.packages.list`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json();
  assert.ok(isRecord(listed) && listed["ok"] === true);
  assert.deepEqual(packageNames(listed["value"]), await publishedNames());
});

test("a browser with WebMCP gets the tools of the site when the page loads, and a browser without it loads none of their code", async (t) => {
  if (assets === undefined) throw new Error("No server.");
  const toolNames = ["site.packages.list", "site.pages.list", "site.pages.read", "site.pages.search"];
  const browser = await chromium.launch({ args: ["--enable-features=WebMCP"] });
  t.after(() => browser.close());
  const plain = await chromium.launch();
  t.after(() => plain.close());
  const scripts = (target: Page): string[] => {
    const loaded: string[] = [];
    target.on("request", (request) => {
      if (request.resourceType() === "script") loaded.push(new URL(request.url()).pathname);
    });
    return loaded;
  };
  const page = await browser.newPage();
  const withTools = scripts(page);
  await page.goto(`${assets.origin}/docs/`, { waitUntil: "networkidle" });
  // The page imports the code of its tools after hydration and registers them one at a time, so the network can be idle before the list is complete.
  await page.waitForFunction(async (count) => {
    const host: unknown = Reflect.get(document, "modelContext");
    const getTools: unknown = typeof host === "object" && host !== null ? Reflect.get(host, "getTools") : undefined;
    if (typeof getTools !== "function") return false;
    const all: unknown = await Reflect.apply(getTools, host, []);
    return Array.isArray(all) && all.length === count;
  }, toolNames.length);
  const tools = await page.evaluate(async () => {
    const host: unknown = Reflect.get(document, "modelContext");
    if (typeof host !== "object" || host === null) return { names: [], result: "", packages: "" };
    const getTools: unknown = Reflect.get(host, "getTools");
    const executeTool: unknown = Reflect.get(host, "executeTool");
    if (typeof getTools !== "function" || typeof executeTool !== "function") return { names: [], result: "", packages: "" };
    const all: unknown = await Reflect.apply(getTools, host, []);
    if (!Array.isArray(all)) return { names: [], result: "", packages: "" };
    const search: unknown = all.find((tool: unknown) => Reflect.get(Object(tool), "name") === "site.pages.search");
    const result: unknown = await Reflect.apply(executeTool, host, [search, { query: "WebMCP" }]);
    const packagesList: unknown = all.find((tool: unknown) => Reflect.get(Object(tool), "name") === "site.packages.list");
    const packages: unknown = await Reflect.apply(executeTool, host, [packagesList, {}]);
    return { names: all.map((tool: unknown) => String(Reflect.get(Object(tool), "name"))).sort(), result: String(result), packages: String(packages) };
  });
  assert.deepEqual(tools.names, toolNames);
  assert.match(tools.result, /"ok":true/);
  const packages: unknown = JSON.parse(tools.packages);
  assert.ok(isRecord(packages) && packages["ok"] === true);
  assert.deepEqual(packageNames(packages["value"]), await publishedNames());

  const without = await plain.newPage();
  const withoutTools = scripts(without);
  await without.goto(`${assets.origin}/docs/`, { waitUntil: "networkidle" });
  assert.equal(await without.evaluate(() => "modelContext" in document || "modelContext" in navigator), false);
  const toolCode = withTools.filter((path) => !withoutTools.includes(path));
  assert.ok(toolCode.length > 0, "the tools load their own code");
});
