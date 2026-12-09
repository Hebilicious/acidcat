import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkMcpSkills } from "@acid-cat/cli";
import { Effect, Layer, Schema } from "effect";
import { build } from "esbuild";

import { App, Mcp, Remote } from "../src/index.ts";
import * as Skill from "../src/Skill.ts";
import * as NodeServer from "../src/NodeServer.ts";
import { mcpRequest } from "./mcp-client.ts";

const SKILL_MD = "---\nname: guide\ndescription: How to use the tools.\n---\n# Guide\n";

const appWith = (skills: Mcp.Skills | undefined, names: readonly string[] = ["guide"]) =>
  App.make({ targets: { mcp: { surfaces: ["mcp"], ...(names.length === 0 ? {} : { options: { mcp: { skills: names } } }) } }, capabilities: [], ...(skills === undefined ? {} : { skills }) });

const options = { name: "skills", version: "0.0.0" };

test("the MCP server fails to start when a skill of its target has no files", () => {
  assert.throws(() => Mcp.toWebHandler(appWith(undefined), Layer.empty, options), /^TypeError: The skill guide of the target mcp: the application gives no files for it\.$/);
});

test("a skill request passes the refusal of the services and the revision checks of every other request", async () => {
  const app = appWith({ guide: Skill.make({ "SKILL.md": SKILL_MD }) });
  const read = (headers: Record<string, string> = {}) => mcpRequest("resources/read", { uri: "skill://guide/SKILL.md" }, { headers: { "Mcp-Name": "skill://guide/SKILL.md", ...headers } });
  const refusing = Mcp.toWebHandler(app, Layer.effectDiscard(Remote.refuse(401, "Authenticate.")), { ...options, services: "per-request" });
  const plain = Mcp.toWebHandler(app, Layer.empty, options);
  const [refused, otherRevision, served] = await Promise.all([refusing(read()), plain(read({ "MCP-Protocol-Version": "2025-11-25" })), plain(read())]);
  await Promise.all([refusing.dispose(), plain.dispose()]);
  assert.deepEqual([refused.status, otherRevision.status, served.status], [401, 400, 200]);
  assert.match(await otherRevision.text(), /"code":-32020/);
});

test("the MCP server of a target with no skill declares no skills, and passes the skill checks of acid-cat conform", async (t) => {
  const app = appWith({ guide: Skill.make({ "SKILL.md": SKILL_MD }) }, []);
  const results = await Effect.runPromise(
    Effect.gen(function* () {
      const handler = yield* Effect.acquireRelease(
        Effect.sync(() => Mcp.toWebHandler(app, Layer.empty, options)),
        (handler) => Effect.promise(handler.dispose),
      );
      const { url } = yield* NodeServer.serve({ "/mcp": handler }, { port: 0 });
      return yield* Effect.promise(() => checkMcpSkills(`${url}/mcp`, App.document(app), "mcp", { signal: t.signal }));
    }).pipe(Effect.scoped),
  );
  assert.deepEqual(results.filter((result) => !result.passed), []);
  assert.equal(results.length, 1);
});

test("App.skill serves a pre-parsed skill and passes checkMcpSkills without bundling yaml", async (t) => {
  const app = appWith({
    guide: App.skill(
      { "SKILL.md": "# Guide\nPlain markdown with pre-parsed frontmatter.\n", "notes.txt": "Call the tools." },
      { name: "guide", description: "How to use the tools.", license: "MIT" },
    ),
  });
  const results = await Effect.runPromise(
    Effect.gen(function* () {
      const handler = yield* Effect.acquireRelease(
        Effect.sync(() => Mcp.toWebHandler(app, Layer.empty, options)),
        (handler) => Effect.promise(handler.dispose),
      );
      const { url } = yield* NodeServer.serve({ "/mcp": handler }, { port: 0 });
      return yield* Effect.promise(() => checkMcpSkills(`${url}/mcp`, App.document(app), "mcp", { signal: t.signal }));
    }).pipe(Effect.scoped),
  );
  assert.deepEqual(results.filter((result) => !result.passed), []);
  assert.ok(results.length > 1);

  assert.throws(
    () => Mcp.toWebHandler(appWith({ guide: App.skill({ "SKILL.md": "# Guide\n" }, { name: "other", description: "Wrong name." }) }), Layer.empty, options),
    /other/u,
  );

  const packageRoot = fileURLToPath(new URL("../", import.meta.url));
  const bundled = await build({
    absWorkingDir: packageRoot,
    stdin: {
      contents: `import { App, Mcp } from "./src/index.ts";
import { Layer } from "effect";
export const handler = Mcp.toWebHandler(
  App.make({
    targets: { mcp: { surfaces: ["mcp"], options: { mcp: { skills: ["guide"] } } } },
    capabilities: [],
    skills: { guide: App.skill({ "SKILL.md": "# Guide\\n" }, { name: "guide", description: "Guide." }) },
  }),
  Layer.empty,
  { name: "edge", version: "0.0.0" },
);`,
      resolveDir: packageRoot,
      loader: "ts",
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const inputs = Object.keys(bundled.metafile.inputs);
  assert.equal(inputs.some((input) => /(?:^|\/)node_modules\/yaml\//u.test(input)), false, `bundled yaml: ${inputs.join(", ")}`);
});

test("skills/get without params.uri returns -32602 without interpolating undefined", async () => {
  const app = appWith({ guide: App.skill({ "SKILL.md": SKILL_MD }, { name: "guide", description: "How to use the tools." }) });
  const handler = Mcp.toWebHandler(app, Layer.empty, options);
  try {
    const response = await handler(mcpRequest("skills/get", {}));
    const parsed = Schema.decodeUnknownSync(Schema.Struct({ error: Schema.Struct({ code: Schema.Number, message: Schema.String }) }))(await response.json());
    assert.equal(parsed.error.code, -32602);
    assert.doesNotMatch(parsed.error.message, /\bundefined\b/u);
    assert.match(parsed.error.message, /uri/u);
  } finally {
    await handler.dispose();
  }
});
