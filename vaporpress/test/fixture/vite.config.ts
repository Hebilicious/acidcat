import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { vaporpress } from "vaporpress/vite";

export default defineConfig({
  define: { __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: true },
  plugins: vaporpress({
    root: fileURLToPath(new URL(".", import.meta.url)),
    app: "src/app.ts",
    exclude: ["draft.md"],
    extraPages: () => [{ path: "/more/outside", file: fileURLToPath(new URL("content/outside.md", import.meta.url)) }],
    search: true,
    preload: (page) => (page.frontmatter["toc"] === true ? ["src/Toc.vue"] : []),
    alwaysRenderSlots: ["Counter"],
    headHtml: '<meta name="theme-color" content="#000000">',
    markdown: { highlight: (code, language, meta) => `<pre class="highlighted" data-language="${language}" data-meta="${meta.replaceAll('"', "&quot;")}"><code>${code.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</code></pre>` },
  }),
});
