import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { canonicalText } from "@acid-cat/catalog";

import { catalogFiles, pklSources, renderedPath, root } from "./catalogs.ts";

for (const source of pklSources()) {
  const rendered = execFileSync("pkl", ["eval", path.join(root, source)], { encoding: "utf-8" });
  const destination = path.join(root, renderedPath(source));
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, canonicalText(JSON.parse(rendered)));
}

const files = catalogFiles();
for (const file of files) {
  const text = readFileSync(path.join(root, file), "utf-8");
  const canonical = canonicalText(JSON.parse(text));
  if (canonical !== text) writeFileSync(path.join(root, file), canonical);
}
process.stdout.write(`Rendered ${pklSources().length} Pkl catalogs. ${files.length} catalogs are in canonical form.\n`);
