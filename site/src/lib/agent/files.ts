import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { parse } from "yaml";
import { readPublishedPackages } from "../packages.ts";
import { pageMarkdown } from "../page-markdown.ts";
import { CONTENT_PATH } from "./content.ts";
import type { Page, SiteContent } from "./content.ts";
import { skillArchivePath, tar } from "./skills.ts";
import type { SkillFile } from "./skills.ts";

const sections = [
  { section: "home", prefix: "/", title: "Home" },
  { section: "docs", prefix: "/docs/", title: "Documentation" },
  { section: "examples", prefix: "/examples/", title: "Examples" },
  { section: "spec", prefix: "/spec/", title: "Specification" },
  { section: "packages", prefix: "/packages/", title: "Packages" },
] as const;

const sectionOf = (path: string): Page["section"] => {
  const found = sections.findLast(({ prefix }) => path === prefix || (prefix !== "/" && path.startsWith(prefix)));
  if (found === undefined) throw new Error(`${path} belongs to no section of the site.`);
  return found.section;
};

const htmlPages = async (dist: string): Promise<string[]> => {
  const entries = await readdir(dist, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name === "index.html")
    .map((entry) => `/${relative(dist, entry.parentPath).split(sep).join(posix.sep)}/`.replace(/^\/+/, "/"))
    .sort();
};

const readPages = async (dist: string, home: string): Promise<Page[]> =>
  Promise.all(
    (await htmlPages(dist)).map(async (path): Promise<Page> => {
      const converted = path === "/" ? homePage(home) : pageMarkdown(await readFile(join(dist, path, "index.html"), "utf8"));
      return { path, title: converted.title, description: converted.description, section: sectionOf(path), markdown: converted.markdown };
    }),
  );

const homePage = (markdown: string): { title: string; description: string; markdown: string } => ({
  title: /^# (.+)$/m.exec(markdown)?.[1] ?? "",
  description: /^> (.+)$/m.exec(markdown)?.[1] ?? "",
  markdown,
});

export const llmsText = (pages: readonly Page[], origin: string, home: string): string => {
  const summary = home.split("\n## ")[0]?.trim() ?? "";
  const links = sections
    .filter(({ section }) => section !== "home")
    .map(({ section, title }) => {
      const items = pages.filter((page) => page.section === section).map((page) => `- [${page.title}](${origin}${page.path}index.md): ${page.description}`);
      return `## ${title}\n\n${items.join("\n")}`;
    });
  const agents = [
    "## For agents",
    "",
    `- [MCP server](${origin}/mcp): the content of this site as MCP tools, and the skill acid-cat through the MCP skills extension. Its Server Card is at ${origin}/mcp/server-card.`,
    `- [HTTP API](${origin}/api/capabilities): the same capabilities through the HTTP surface of AcidCat. The catalog is at ${origin}/api/catalog.`,
    `- [Agent skills](${origin}/.well-known/agent-skills/index.json): the skill that tells an agent how to build with AcidCat.`,
    "",
    "## Optional",
    "",
    `- [Full text](${origin}/llms-full.txt): every page of this site as Markdown, in one file.`,
  ];
  return `${[summary, ...links, agents.join("\n")].join("\n\n")}\n`;
};

const frontmatterDescription = (skill: string): string => {
  const frontmatter: unknown = parse(/^---\r?\n([\s\S]*?)\r?\n---\r?$/m.exec(skill)?.[1] ?? "", { version: "1.2", schema: "core" });
  const description: unknown = typeof frontmatter === "object" && frontmatter !== null ? Reflect.get(frontmatter, "description") : undefined;
  if (typeof description !== "string") throw new Error("The frontmatter of a SKILL.md has no string description.");
  return description.trim();
};

const skillFiles = async (directory: string): Promise<SkillFile[]> => {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join(posix.sep))
    .sort();
  return Promise.all(names.map(async (name) => ({ name, data: new Uint8Array(await readFile(join(directory, name))) })));
};

const writeSkills = async (dist: string, skillsRoot: string): Promise<void> => {
  const names = (await readdir(skillsRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const skills = await Promise.all(
    names.map(async (name) => {
      const files = await skillFiles(join(skillsRoot, name));
      const skill = files.find((file) => file.name === "SKILL.md");
      if (skill === undefined) throw new Error(`The skill ${name} has no SKILL.md.`);
      const archive = gzipSync(tar(files));
      const url = skillArchivePath(name);
      await writeOut(dist, url, archive);
      return {
        name,
        type: "archive",
        description: frontmatterDescription(new TextDecoder().decode(skill.data)),
        url,
        digest: `sha256:${createHash("sha256").update(archive).digest("hex")}`,
      };
    }),
  );
  await writeOut(dist, "/.well-known/agent-skills/index.json", `${JSON.stringify({ $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills }, null, 2)}\n`);
};

const writeOut = async (dist: string, path: string, data: string | Buffer): Promise<void> => {
  const file = join(dist, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
};

export interface AgentFilesOptions {
  readonly dist: string;
  readonly repositoryRoot: string;
  readonly origin: string;
}

/** Writes the Markdown of each page, /content.json, llms.txt, llms-full.txt and the agent skills into the build. */
export const writeAgentFiles = async ({ dist, repositoryRoot, origin }: AgentFilesOptions): Promise<void> => {
  const home = await readFile(new URL("home.md", import.meta.url), "utf8");
  const pages = await readPages(dist, home);
  const packages = (await readPublishedPackages(repositoryRoot)).map(({ name, registry, version, description, install, url }) => ({ name, registry, version, description, install, url }));
  const content: SiteContent = { pages, packages };
  await Promise.all([
    ...pages.map((page) => writeOut(dist, `${page.path}index.md`, page.markdown)),
    writeOut(dist, CONTENT_PATH, JSON.stringify(content)),
    writeOut(dist, "/llms.txt", llmsText(pages, origin, home)),
    writeOut(dist, "/llms-full.txt", pages.map((page) => page.markdown).join("\n\n---\n\n")),
    writeSkills(dist, join(repositoryRoot, "skills")),
  ]);
};
