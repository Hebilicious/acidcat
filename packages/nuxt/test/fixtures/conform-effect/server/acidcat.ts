import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { Http, Mcp, Session } from "@acid-cat/core-effect";
import * as Skill from "@acid-cat/core-effect/Skill";
import { Layer } from "effect";

import { fixture as withoutSkills, fixtureLayer } from "../../../../../core-effect/test/fixture.ts";
import { defineAcidCatServer } from "../../../../src/runtime/server/define.ts";

const require = createRequire(import.meta.url);
const skillsRoot = path.join(path.dirname(require.resolve("@acid-cat/cli/conformance/fixture.acidcat.json")), "mcp-skills");

function readSkillFiles(dir: string, prefix = ""): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      Object.assign(result, readSkillFiles(full, rel));
    } else if (entry.isFile()) {
      result[rel] = readFileSync(full, "utf-8");
    }
  }
  return result;
}

const skills = {
  "fixture-guide": Skill.make(readSkillFiles(path.join(skillsRoot, "fixture-guide"))),
  "fixture-other": Skill.make(readSkillFiles(path.join(skillsRoot, "fixture-other"))),
};

const fixture = { ...withoutSkills, skills };

export default defineAcidCatServer({
  http: (settings) =>
    Http.toWebHandler(fixture, Layer.fresh(fixtureLayer), {
      ...settings,
      attachments: { store: Session.memoryAttachmentStore(), maximumBytes: 1_048_576 },
    }),
  mcp: (settings) =>
    Mcp.toWebHandler(fixture, Layer.fresh(fixtureLayer), {
      ...settings,
      name: "fixture",
      version: "0.0.0",
      attachments: { store: Session.memoryAttachmentStore() },
    }),
});
