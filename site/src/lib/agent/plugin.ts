import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { mcpSkillFrontmatter } from "@acid-cat/shared-ts/skills";
import { acidcat, definePlugin } from "vaporpress/vite";
import type { PluginFile, VaporpressPlugin } from "vaporpress/vite";
import { SKILLS_INDEX_PATH } from "../../../worker/discovery.ts";
import { skillArchivePath, tar } from "./skills.ts";
import type { SkillFile } from "./skills.ts";

const frontmatterDescription = (skill: string): string => {
  const frontmatter = mcpSkillFrontmatter(skill);
  if (typeof frontmatter === "string") throw new Error(`The frontmatter of a SKILL.md: ${frontmatter}.`);
  return frontmatter.description.trim();
};

const skillFiles = async (directory: string): Promise<SkillFile[]> => {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join(posix.sep))
    .sort();
  return Promise.all(names.map(async (name) => ({ name, data: new Uint8Array(await readFile(join(directory, name))) })));
};

const agentSkillFiles = async (skillsRoot: string): Promise<PluginFile[]> => {
  const names = (await readdir(skillsRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const skills = await Promise.all(
    names.map(async (name) => {
      const files = await skillFiles(join(skillsRoot, name));
      const skill = files.find((file) => file.name === "SKILL.md");
      if (skill === undefined) throw new Error(`The skill ${name} has no SKILL.md.`);
      const archive = gzipSync(tar(files));
      return {
        file: { path: skillArchivePath(name), content: new Uint8Array(archive) },
        entry: { name, type: "archive", description: frontmatterDescription(new TextDecoder().decode(skill.data)), url: skillArchivePath(name), digest: `sha256:${createHash("sha256").update(archive).digest("hex")}` },
      };
    }),
  );
  const index = { $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills: skills.map(({ entry }) => entry) };
  return [...skills.map(({ file }) => file), { path: SKILLS_INDEX_PATH, content: `${JSON.stringify(index, null, 2)}\n` }];
};

const workerModule = (name: string): string => fileURLToPath(new URL(`../../../worker/${name}`, import.meta.url));

const acidcatSite = (repositoryRoot: string): VaporpressPlugin =>
  definePlugin({
    name: "acidcat-site",
    routes: [
      { path: "/api{/}?", module: workerModule("documents.ts") },
      { path: "/.well-known/:document(api-catalog|ai-catalog.json)", module: workerModule("documents.ts") },
    ],
    llms: `## Agent skills\n\n- [acid-cat](${SKILLS_INDEX_PATH}): the skill that tells an agent how to build with AcidCat.`,
    files: () => agentSkillFiles(join(repositoryRoot, "skills")),
  });

const acidcatSitePages = definePlugin({ name: "acidcat-site-pages", routes: [{ path: "/*", module: workerModule("pages.ts") }] });

export const agentPlugins = (repositoryRoot: string): readonly VaporpressPlugin[] => [acidcatSite(repositoryRoot), acidcat({ capabilities: "src/lib/agent/capabilities.ts" }), acidcatSitePages];
