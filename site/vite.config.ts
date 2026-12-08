import { fileURLToPath } from "node:url";
import { relative } from "node:path";
import cssforge from "@hebilicious/cssforge-unplugin/vite";
import { cloudflare } from "@vaporpress/cloudflare";
import { defineConfig } from "vite";
import { inlineScript, siteFiles, vaporpress } from "vaporpress/vite";
import { agentPlugin } from "./src/lib/agent/plugin.ts";
import { writeExampleFragments } from "./src/lib/example-fragments.ts";
import { readFavicon } from "./src/lib/favicon.ts";
import { inlineStyles, markRoutes } from "./src/lib/route-styles.ts";
import { fontPreloadHtml } from "./src/lib/fonts.ts";
import { writeExplorerSources } from "./src/lib/example-highlight.ts";
import { expandComponents } from "./src/lib/markdown/components.ts";
import { highlightBlock, headingAnchors, externalLinks } from "./src/app/markdown.ts";
import { searchModuleMeta } from "./src/app/search-module.ts";
import { headingSlug } from "./src/lib/heading-slug.ts";
import { siteUrl } from "./src/lib/social.ts";
import { readSpecPages } from "./src/lib/spec-pages.ts";

const root = fileURLToPath(new URL(".", import.meta.url));
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const content = fileURLToPath(new URL("content", import.meta.url));
const specPages = await readSpecPages(repositoryRoot);
const favicon = await readFavicon();
const outDir = fileURLToPath(new URL("dist", import.meta.url));
const packagesPage = new Set(
  ["content/packages.vue", "src/components/PackagesPage.vue", "src/components/packages.data.ts", "src/lib/package-groups.ts", "src/lib/packages-page.ts"].map((file) => fileURLToPath(new URL(file, import.meta.url))),
);
const specFiles = new Map(specPages.map((page) => [fileURLToPath(new URL(`../${page.source}`, import.meta.url)), page]));

const pageInputScript = await inlineScript(fileURLToPath(new URL("src/app/page-input.ts", import.meta.url)));

const searchModuleHtml = (files: readonly string[]): string => {
  const chunks = files.filter((file) => /\/search\.[\w-]+\.js$/.test(file));
  if (chunks.length !== 1) throw new Error(`The build has ${chunks.length} chunks for vaporpress/search, not one.`);
  return `<meta name="${searchModuleMeta}" content="${chunks[0] ?? ""}">`;
};

const specMarkdown = (file: string): string | undefined => {
  const page = specFiles.get(file);
  if (page === undefined) return undefined;
  return ["---", `title: ${JSON.stringify(page.title)}`, `description: ${JSON.stringify(page.description)}`, `source: ${JSON.stringify(page.source)}`, "---", "", page.body].join("\n");
};

export default defineConfig({
  build: {
    outDir,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rollupOptions: { output: { chunkFileNames: "assets/[name].[hash].js", assetFileNames: "assets/[name].[hash].[ext]" } },
  },
  environments: {
    client: {
      build: {
        rollupOptions: {
          output: {
            entryFileNames: "assets/[name].[hash].js",
            codeSplitting: { groups: [{ name: "packages", test: (id) => packagesPage.has(id.replace(/\?.*$/, "")), includeDependenciesRecursively: false }] },
          },
        },
      },
    },
  },
  css: { postcss: { plugins: [markRoutes()] } },
  publicDir: "public",
  server: { fs: { allow: [repositoryRoot] } },
  plugins: [
    cssforge({ config: fileURLToPath(new URL("cssforge.config.ts", import.meta.url)) }),
    vaporpress({
      root,
      app: "src/app/app.ts",
      pages: "content",
      pageMarkdownFiles: { "/": "src/lib/agent/home.md" },
      extraPages: () => specPages.map((page) => ({ path: `/${page.id}`, file: fileURLToPath(new URL(`../${page.source}`, import.meta.url)) })),
      site: siteUrl,
      plugins: [
        siteFiles({ cards: false, llmsSections: { "/docs/": "Documentation", "/spec/": "Specification" } }),
        await agentPlugin(repositoryRoot),
        cloudflare({ worker: { name: "acidcat", compatibilityDate: "2026-11-01", workersDev: true } }),
      ],
      search: true,
      scripts: "after-paint",
      alwaysRenderSlots: ["DocTabs", "JokiTabsList", "JokiTabsTab", "JokiTabsPanel"],
      headHtml: `<meta name="theme-color" content="#0b0e14"><link rel="icon" type="image/svg+xml" href="${favicon.href}">`,
      markdown: {
        transformSource: (source, file) => expandComponents(specMarkdown(file) ?? source, { page: relative(repositoryRoot, file), repositoryRoot, content }),
        slugify: headingSlug,
        highlight: highlightBlock,
        hastPlugins: [headingAnchors, externalLinks],
      },
      preload: (page) => (page.frontmatter["layout"] === "home" ? [] : ["src/app/DocsLayout.vue"]),
      transformHtml: (html, page, { files }) => {
        const fonts = fontPreloadHtml(page.path === "/" ? "home" : "docs", files);
        const docsOnly = page.path === "/" ? "" : pageInputScript;
        return writeExplorerSources(html.replace("</head>", `${fonts}${searchModuleHtml(files)}${docsOnly}</head>`), repositoryRoot);
      },
      afterBuild: async () => {
        await inlineStyles(outDir);
        await favicon.write(outDir);
        await writeExampleFragments(outDir, repositoryRoot);
      },
    }),
  ],
});
