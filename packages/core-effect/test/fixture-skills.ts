import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";

import * as Skill from "../src/Skill.ts";
import { fixture as withoutSkills } from "./fixture.ts";

const directory = new URL("mcp-skills/", import.meta.resolve("@acid-cat/cli/conformance/fixture.acidcat.json"));

const skills = await Effect.runPromise(
  Effect.all({ "fixture-guide": Skill.read(new URL("fixture-guide/", directory)), "fixture-other": Skill.read(new URL("fixture-other/", directory)) }).pipe(Effect.provide(NodeServices.layer)),
);

export const fixture = { ...withoutSkills, skills };
