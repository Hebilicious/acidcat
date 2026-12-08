import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { mcpSkillFrontmatter } from "@acid-cat/shared-ts/skill";
import { acidcat, definePlugin, readSkill } from "vaporpress/vite";
import type { PluginFile, VaporpressPlugin } from "vaporpress/vite";
import { SKILLS_INDEX_PATH } from "../../../worker/discovery.ts";
import { fileBytes, skillArchivePath, tar } from "./skills.ts";

type Skills = Record<string, Awaited<ReturnType<typeof readSkill>>>;

const frontmatterDescription = (skill: string): string => {
  const frontmatter = mcpSkillFrontmatter(skill);
  if (!frontmatter.ok) throw new Error(`The frontmatter of a SKILL.md: ${frontmatter.error}.`);
  return frontmatter.value.description.trim();
};

const readSkills = async (skillsRoot: string): Promise<Skills> => {
  const names = (await readdir(skillsRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readSkill(join(skillsRoot, name))] as const)));
};

const agentSkillFiles = (skills: Skills): PluginFile[] => {
  const archives = Object.entries(skills).map(([name, files]) => {
    const skill = files["SKILL.md"];
    if (skill === undefined) throw new Error(`The skill ${name} has no SKILL.md.`);
    const archive = gzipSync(tar(files));
    return {
      file: { path: skillArchivePath(name), content: new Uint8Array(archive) },
      entry: { name, type: "archive", description: frontmatterDescription(new TextDecoder().decode(fileBytes(skill))), url: skillArchivePath(name), digest: `sha256:${createHash("sha256").update(archive).digest("hex")}` },
    };
  });
  const index = { $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills: archives.map(({ entry }) => entry) };
  return [...archives.map(({ file }) => file), { path: SKILLS_INDEX_PATH, content: `${JSON.stringify(index, null, 2)}\n` }];
};

const workerModule = (name: string): string => fileURLToPath(new URL(`../../../worker/${name}`, import.meta.url));

const acidcatSite = (skills: Skills): VaporpressPlugin =>
  definePlugin({
    name: "acidcat-site",
    routes: [
      { path: "/api{/}?", module: workerModule("documents.ts") },
      { path: "/.well-known/:document(api-catalog|ai-catalog.json)", module: workerModule("documents.ts") },
    ],
    llms: `## Agent skills\n\n- [acid-cat](${SKILLS_INDEX_PATH}): the skill that tells an agent how to build with AcidCat.`,
    files: () => agentSkillFiles(skills),
  });

const acidcatSitePages = definePlugin({ name: "acidcat-site-pages", routes: [{ path: "/*", module: workerModule("pages.ts") }] });

export const agentPlugins = async (repositoryRoot: string): Promise<readonly VaporpressPlugin[]> => {
  const skills = await readSkills(join(repositoryRoot, "skills"));
  return [acidcatSite(skills), acidcat({ capabilities: "src/lib/agent/capabilities.ts", skills, name: "acidcat-site", serviceDocs: { site: "/docs/" } }), acidcatSitePages];
};
