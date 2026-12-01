import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { npmPackages, pack, parseObject, root, sharedPackage, stringMember, stringRecord } from "./npm-packages.ts";

const project = path.join(root, ".out", "npm-install");
rmSync(project, { recursive: true, force: true });
mkdirSync(project, { recursive: true });

const readManifest = (file: string) => parseObject(readFileSync(file, "utf8"), file);

const installedVersion = (directory: string, name: string) => {
  const file = path.join(root, directory, "node_modules", name, "package.json");
  return stringMember(readManifest(file), "version", file);
};

const packages = npmPackages.map((npmPackage) => {
  const file = path.join(root, npmPackage.directory, "package.json");
  return { ...npmPackage, file, manifest: readManifest(file), tarball: `file:${pack(npmPackage, project).tarball}` };
});

const tarballs = Object.fromEntries(packages.map(({ name, tarball }) => [name, tarball]));

const lockedVersions = Object.fromEntries(
  packages.flatMap(({ directory, file, manifest }) =>
    ["dependencies", "peerDependencies"].flatMap((member) =>
      Object.keys(manifest[member] === undefined ? {} : stringRecord(manifest[member], `${file}: ${member}`))
        .filter((name) => !(name in tarballs))
        .map((name) => [name, installedVersion(directory, name)]),
    ),
  ),
);

const specifiers = packages.flatMap(({ name, file, manifest }) => {
  const subpaths = typeof manifest.exports === "string" ? ["."] : Object.keys(stringRecord(manifest.exports, `${file}: exports`));
  return subpaths.map((subpath) => name + subpath.slice(1));
});

const importEach = specifiers
  .map((specifier, index) =>
    specifier.endsWith(".json") ? `import json${index} from "${specifier}" with { type: "json" };` : `import * as module${index} from "${specifier}";`,
  )
  .join("\n");

const program = `${importEach}
import { defineApp, defineCapability, httpHandler, ok } from "@acid-cat/core-ts";
import { serve } from "@acid-cat/core-ts/node";
import { App, Capability, Http } from "@acid-cat/core-effect";
import { Effect } from "effect";

const plain = defineApp({
  title: "Plain",
  targets: { api: { surfaces: ["http"] } },
  capabilities: [defineCapability({ id: "plain.ping", description: "Answer a ping.", audience: ["api"], run: () => ok(null) })],
});

const effect = App.make({
  title: "Effect",
  targets: { api: { surfaces: ["http"] } },
  capabilities: [Capability.make({ id: "effect.ping", description: "Answer a ping.", audience: ["api"], run: () => Effect.succeed(null) })],
});

await using server = await serve({ "/plain": httpHandler(plain, { base: "/plain", context: {} }), "/effect": Http.toWebHandler(effect, { base: "/effect" }) }, { port: 0 });

for (const id of ["plain.ping", "effect.ping"]) {
  const response = await fetch(\`\${server.url}/\${id.split(".")[0]}/capabilities/\${id}\`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const outcome = JSON.stringify(await response.json());
  if (outcome !== JSON.stringify({ ok: true, value: null })) throw new Error(\`\${id} answered \${response.status} \${outcome}\`);
}
`;

const files = {
  "package.json": {
    type: "module",
    private: true,
    dependencies: { ...tarballs, "@types/node": installedVersion(".", "@types/node"), effect: lockedVersions.effect, "@effect/platform-node": lockedVersions["@effect/platform-node"] },
  },
  "pnpm-workspace.yaml": { overrides: { ...tarballs, ...lockedVersions } },
  "tsconfig.json": {
    compilerOptions: { target: "esnext", module: "nodenext", strict: true, skipLibCheck: false, noEmit: true, resolveJsonModule: true, types: ["node"] },
  },
};
for (const [name, content] of Object.entries(files)) writeFileSync(path.join(project, name), JSON.stringify(content, null, 2));
writeFileSync(path.join(project, "main.ts"), program);

const run = (command: string, args: readonly string[]) => execFileSync(command, args, { cwd: project, stdio: "inherit" });

run("pnpm", ["install", "--prefer-offline"]);

const mentions = packages.flatMap(({ name }) =>
  readdirSync(path.join(project, "node_modules", name), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => {
      const text = readFileSync(file, "utf8");
      const published = path.basename(file) === "package.json" ? JSON.stringify({ ...parseObject(text, file), devDependencies: undefined }) : text;
      return published.includes(sharedPackage);
    }),
);
if (mentions.length > 0) throw new Error(`These installed files name ${sharedPackage}, which is not published:\n${mentions.join("\n")}`);

run(path.join(root, "node_modules", ".bin", "tsc"), ["-p", "."]);
run("node", ["main.ts"]);
run(path.join(project, "node_modules", ".bin", "acid-cat"), ["--version"]);
