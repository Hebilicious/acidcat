import { globSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import type { Options as VueOptions } from "@vitejs/plugin-vue";
import type { Plugin, PluginOption, ViteBuilder } from "vite";
import vueRouter from "vue-router/vite";
import { dataPlugin } from "./data.ts";
import { routerWithoutGlobalComponents } from "./router-components.ts";
import { imagePlugin } from "./images.ts";
import type { ImageOptions } from "./images.ts";
import { leanTemplates } from "./lean.ts";
import { compileMarkdown } from "./markdown.ts";
import type { MarkdownOptions } from "./markdown.ts";
import { pageUrl, prerender } from "./prerender.ts";
import type { DocumentOptions } from "./prerender.ts";
import { searchIndexJson, searchMeta } from "./search-index.ts";
import { devPageUrl, devSearchIndexUrl } from "./search-shared.ts";

export type { BuildFiles } from "./prerender.ts";
export { inlineScript } from "./inline-script.ts";

export interface VaporpressOptions extends DocumentOptions {
  /** The folder of the site. The default is the folder where Vite runs. */
  readonly root?: string;
  /** The module whose default export is the site, from `defineSite`. The path is relative to the root of Vite. */
  readonly app: string;
  /** The folder of the pages, relative to the root of Vite. Each `.md` and `.vue` file in it is a route. */
  readonly pages?: string;
  /** Globs of files in the folder of the pages that are not pages, relative to that folder. */
  readonly exclude?: readonly string[];
  readonly markdown?: MarkdownOptions;
  /** Pages whose files are outside the folder of the pages, such as the files of a specification in another folder of the repository. */
  readonly extraPages?: () => readonly ExtraPage[] | Promise<readonly ExtraPage[]>;
  /** The image service: WebP files at several widths, and the size of each image. `false` keeps each image as it is. */
  readonly images?: false | ImageOptions;
  /** Runs after the build has written every page, with the folder of the build. */
  readonly afterBuild?: (outDir: string) => void | Promise<void>;
  /** Indexes the content of each built page for `loadSearch` of `vaporpress/search`. A page marks its content with the attribute `data-search`. */
  readonly search?: boolean;
  /** Options for `@vitejs/plugin-vue`. The framework compiles every component in Vapor mode. */
  readonly vue?: VueOptions;
  readonly alwaysRenderSlots?: readonly string[];
}

export interface ExtraPage {
  /** The path of the route, such as `/spec/catalog`. */
  readonly path: string;
  /** The absolute path of the `.md` or `.vue` file of the page. */
  readonly file: string;
}

const clientEntry = fileURLToPath(new URL("./client/entry-client.ts", import.meta.url));
const serverEntry = fileURLToPath(new URL("./client/entry-server.ts", import.meta.url));
const appModule = "virtual:vaporpress/app";
const resolvedAppModule = `\0${appModule}`;
export const clientEntryName = "vaporpress";
const leanQuery = "?lean";

const splitId = (id: string): { readonly file: string; readonly query: string } => {
  const index = id.indexOf("?");
  return index === -1 ? { file: id, query: "" } : { file: id.slice(0, index), query: id.slice(index) };
};

const isPageFile = (file: string): boolean => file.endsWith(".md") || file.endsWith(".vue");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

interface DevServerEntry {
  readonly paths: () => readonly string[];
  readonly render: (path: string) => Promise<{ readonly html: string }>;
}

const isDevServerEntry = (value: unknown): value is DevServerEntry => isRecord(value) && typeof value["paths"] === "function" && typeof value["render"] === "function";

const devDocument = (options: VaporpressOptions): string =>
  [
    "<!doctype html>",
    `<html lang="${options.lang ?? "en"}">`,
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    options.headHtml ?? "",
    options.search === true ? searchMeta(devSearchIndexUrl) : "",
    "</head>",
    `<body><div id="app"></div><script type="module" src="/@fs${clientEntry}"></script></body>`,
    "</html>",
  ].join("");

/** The Vite plugins of a site: Markdown pages, Vue in Vapor mode, routes from files, the dev server and the static build. */
export const vaporpress = (options: VaporpressOptions): PluginOption[] => {
  const siteRoot = resolve(options.root ?? process.cwd());
  const pagesDir = resolve(siteRoot, options.pages ?? "pages");
  const routeFiles = new Map<string, string>();
  const slotComponents = new Set(options.alwaysRenderSlots);
  let markdownOptions: MarkdownOptions = { root: siteRoot, ...options.markdown };
  let extraPages: Promise<readonly ExtraPage[]> | undefined;
  const readExtraPages = (): Promise<readonly ExtraPage[]> => {
    extraPages ??= Promise.resolve(options.extraPages?.() ?? []).then((pages) => {
      for (const page of pages) routeFiles.set(page.path, relative(siteRoot, page.file));
      return pages;
    });
    return extraPages;
  };

  const markdown: Plugin = {
    name: "vaporpress:markdown",
    enforce: "pre",
    configResolved(config) {
      if (options.images === false) return;
      markdownOptions = { root: siteRoot, ...options.markdown, images: config.publicDir === "" ? {} : { publicDir: config.publicDir } };
    },
    async transform(code, id) {
      const { file, query } = splitId(id);
      if (!file.endsWith(".md") || (query !== "" && query !== leanQuery)) return undefined;
      const { sfc } = await compileMarkdown(code, file, markdownOptions);
      return { code: sfc, map: null };
    },
    handleHotUpdate(context) {
      if (!context.file.endsWith(".md")) return;
      const read = context.read;
      context.read = async () => (await compileMarkdown(await read(), context.file, markdownOptions)).sfc;
    },
  };

  const core: Plugin = {
    name: "vaporpress:core",
    sharedDuringBuild: true,
    config() {
      return {
        root: siteRoot,
        appType: "custom",
        resolve: { dedupe: ["vue", "vue-router"] },
        builder: { sharedConfigBuild: true },
        build: { manifest: true },
        environments: {
          client: { build: { manifest: true, rollupOptions: { input: { [clientEntryName]: clientEntry } } } },
          ssr: {
            build: {
              outDir: join(siteRoot, "node_modules/.vaporpress/server"),
              emptyOutDir: true,
              copyPublicDir: false,
              rollupOptions: { input: { server: serverEntry } },
            },
          },
        },
      };
    },
    resolveId(id) {
      return id === appModule ? resolvedAppModule : undefined;
    },
    load(id) {
      return id === resolvedAppModule ? `export { default } from ${JSON.stringify(resolve(siteRoot, options.app))};` : undefined;
    },
    async buildStart() {
      if (this.environment.name !== "client" || this.environment.mode !== "build") return;
      const files = [...globSync("**/*.{md,vue}", { cwd: pagesDir, exclude: [...(options.exclude ?? [])] }).map((file) => join(pagesDir, file)), ...(await readExtraPages()).map((page) => page.file)];
      for (const file of files) this.emitFile({ type: "chunk", id: `${file}${leanQuery}`, preserveSignature: "exports-only" });
    },
    transform: {
      order: "post",
      handler(code, id) {
        const { file, query } = splitId(id);
        if (query !== leanQuery || !isPageFile(file)) return undefined;
        return { code: leanTemplates(code, slotComponents), map: null };
      },
    },
    configureServer(server) {
      return () => {
        server.middlewares.use((request, response, next) => {
          const url = new URL(request.url ?? "/", "http://localhost");
          if (request.method !== "GET" || options.search !== true || (url.pathname !== devSearchIndexUrl && url.pathname !== devPageUrl)) return next();
          const answer = async (): Promise<{ readonly type: string; readonly body: string }> => {
            const entry: unknown = await server.ssrLoadModule(serverEntry);
            if (!isDevServerEntry(entry)) throw new Error("The server entry does not export paths and render.");
            if (url.pathname === devPageUrl) return { type: "text/html", body: (await entry.render(url.searchParams.get("url") ?? "/")).html };
            const pages = await Promise.all(entry.paths().map(async (path) => ({ url: pageUrl(path), html: (await entry.render(pageUrl(path))).html })));
            return { type: "application/json", body: searchIndexJson(pages) };
          };
          void answer().then(({ type, body }) => {
            response.setHeader("Content-Type", type);
            response.end(body);
          }, next);
        });
        server.middlewares.use((request, response, next) => {
          const accept = request.headers.accept ?? "";
          if (request.method !== "GET" || !accept.includes("text/html")) return next();
          void server.transformIndexHtml(request.url ?? "/", devDocument(options)).then((html) => {
            response.setHeader("Content-Type", "text/html");
            response.end(html);
          }, next);
        });
      };
    },
    async buildApp(builder: ViteBuilder) {
      const { client, ssr } = builder.environments;
      if (client === undefined || ssr === undefined) throw new Error("The site needs the client and the ssr environments of Vite.");
      await builder.build(client);
      await builder.build(ssr);
      await prerender({
        root: siteRoot,
        outDir: resolve(siteRoot, client.config.build.outDir),
        serverEntry: join(resolve(siteRoot, ssr.config.build.outDir), "server.js"),
        routeFiles,
        options,
        clientEntryName,
        search: options.search === true,
        assetsDir: client.config.build.assetsDir,
      });
      await options.afterBuild?.(resolve(siteRoot, client.config.build.outDir));
    },
  };

  return [
    markdown,
    vueRouter({
      root: siteRoot,
      routesFolder: [{ src: pagesDir }],
      exclude: (options.exclude ?? []).map((glob) => join(pagesDir, glob)),
      extensions: [".vue", ".md"],
      dts: false,
      async beforeWriteFiles(rootRoute) {
        for (const page of await readExtraPages()) rootRoute.insert(page.path.replace(/^\//, ""), page.file);
      },
      extendRoute(route) {
        const component = route.components.get("default");
        if (component !== undefined) routeFiles.set(route.fullPath, relative(siteRoot, component));
      },
    }),
    vue({ ...options.vue, include: [/\.vue$/, /\.md$/], features: { ...options.vue?.features, vapor: true } }),
    dataPlugin(),
    ...(options.images === false ? [] : [imagePlugin(siteRoot, options.images)]),
    routerWithoutGlobalComponents(),
    core,
  ];
};
