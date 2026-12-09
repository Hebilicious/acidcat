import { defineNuxtConfig } from "nuxt/config";

export default defineNuxtConfig({
  modules: ["../../../src/module"],
  devtools: { enabled: false },
  nitro: {
    esbuild: {
      options: { target: "esnext" },
    },
  },
  acidCat: {
    catalog: "../../../../cli/conformance/fixture.acidcat.json",
    core: "effect",
    server: "server/acidcat",
    http: { target: "api", base: "/api", websocket: true },
    mcp: { target: "mcp", path: "/mcp" },
    webmcp: false,
    client: false,
    allowedOrigins: ["https://allowed.acid-cat.invalid"],
  },
});
