import { mkdirSync, writeFileSync } from "node:fs";
import { generate } from "@acid-cat/cli";
import { catalog } from "./fixture.ts";

mkdirSync(".out/cores", { recursive: true });
for (const core of ["ts", "effect"] as const) {
  writeFileSync(".out/cores/" + core + ".ts", generate(catalog, core));
}
