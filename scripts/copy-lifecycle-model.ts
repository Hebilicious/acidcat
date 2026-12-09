import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { npmPackages, pack, root } from "./npm-packages.ts";

const MODEL = path.join(root, "model", "lifecycle");
const FILES = ["Session.tla", "FixtureSession.tla", "PollLease.tla", "Webhook.tla", "Facts.tla"];
const PACKED_DIRECTORY = "dist/lifecycle";

const copyOnly = process.argv[2] === "--copy-to" ? process.argv[3] : undefined;

if (copyOnly !== undefined) {
  const destination = path.resolve(copyOnly);
  mkdirSync(destination, { recursive: true });
  for (const file of FILES) copyFileSync(path.join(MODEL, file), path.join(destination, file));
  process.exit(0);
}

const cli = npmPackages.find((npmPackage) => npmPackage.name === "@acid-cat/cli");
if (cli === undefined) throw new Error("scripts/npm-packages.ts does not list @acid-cat/cli.");
const destination = path.join(root, cli.directory, PACKED_DIRECTORY);

mkdirSync(destination, { recursive: true });
for (const file of FILES) copyFileSync(path.join(MODEL, file), path.join(destination, file));
mkdirSync(path.join(root, ".tmp"), { recursive: true });
const scratch = mkdtempSync(path.join(root, ".tmp", "cli-pack-"));
const isolated = mkdtempSync(path.join(tmpdir(), "acid-cat-cli-isolated-"));
try {
  const packed = pack(cli, scratch);
  const problems = FILES.flatMap((file) => {
    const packedPath = `${PACKED_DIRECTORY}/${file}`;
    if (!packed.files.includes(packedPath)) return [`the package has no ${packedPath}`];
    const text = execFileSync("tar", ["-xzOf", packed.tarball, `package/${packedPath}`], { encoding: "utf-8" });
    return text === readFileSync(path.join(MODEL, file), "utf-8") ? [] : [`${packedPath} in the package is not model/lifecycle/${file}`];
  });
  if (problems.length > 0) {
    console.error(`@acid-cat/cli: ${problems.join("; ")}.`);
    process.exitCode = 1;
  } else {
    execFileSync("tar", ["-xzf", packed.tarball, "-C", isolated]);
    symlinkSync(path.join(root, cli.directory, "node_modules"), path.join(isolated, "package", "node_modules"), "dir");
    const checkIsolated = `import { conform } from "./package/dist/index.js";
const results = await conform({ webmcp: () => () => undefined, deadline: 10 });
const lifecycle = results.find((each) => each.name.includes("lifecycle model"));
if (lifecycle === undefined || !lifecycle.passed) {
  throw new Error("isolated dist/index.js did not run the lifecycle check: " + JSON.stringify(lifecycle));
}
`;
    execFileSync(process.execPath, ["--input-type=module", "--eval", checkIsolated], { cwd: isolated, stdio: "inherit" });
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(isolated, { recursive: true, force: true });
}
