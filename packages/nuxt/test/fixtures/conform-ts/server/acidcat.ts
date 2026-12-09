import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { defineApp, httpHandler, mcpHandler, memoryAttachmentStore } from "@acid-cat/core-ts";
import { readSkill } from "@acid-cat/core-ts/node";
import { defineAcidCatServer } from "../../../../src/runtime/server/define.ts";

import { fixture as withoutSkills, options } from "../../../../../core-ts/test/fixture.ts";

const require = createRequire(import.meta.url);
const skillsDir = new URL("mcp-skills/", pathToFileURL(require.resolve("@acid-cat/cli/conformance/fixture.acidcat.json")));

const fixture = defineApp({
  ...withoutSkills,
  skills: {
    "fixture-guide": await readSkill(new URL("fixture-guide/", skillsDir)),
    "fixture-other": await readSkill(new URL("fixture-other/", skillsDir)),
  },
});

export default defineAcidCatServer({
  http: (settings) =>
    httpHandler(fixture, { ...settings, ...options(), attachments: { store: memoryAttachmentStore(), maximumBytes: 1_048_576 } }),
  mcp: (settings) =>
    mcpHandler(fixture, { ...settings, name: "fixture", version: "0.0.0", ...options(), attachments: { store: memoryAttachmentStore() } }),
});
