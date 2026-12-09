import { defineNuxtConfig } from "nuxt/config";

export default defineNuxtConfig({
  modules: ["../../../src/module"],
  devtools: { enabled: false },
  acidCat: {
    catalog: "../../../playground/catalog.acidcat.json",
    core: "effect",
    server: "server/acidcat",
  },
});
