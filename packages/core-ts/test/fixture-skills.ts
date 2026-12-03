import { defineApp } from "../src/index.ts";
import { readSkill } from "../src/node.ts";
import { fixture as withoutSkills } from "./fixture.ts";

const skills = new URL("mcp-skills/", import.meta.resolve("@acid-cat/cli/conformance/fixture.acidcat.json"));

export const fixture = defineApp({
  ...withoutSkills,
  skills: {
    "fixture-guide": await readSkill(new URL("fixture-guide/", skills)),
    "fixture-other": await readSkill(new URL("fixture-other/", skills)),
  },
});
