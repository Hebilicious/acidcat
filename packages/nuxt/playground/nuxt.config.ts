import { defineNuxtConfig } from "nuxt/config";

import acidCatModule from "../src/module.ts";

export default defineNuxtConfig({
  compatibilityDate: "latest",
  devtools: { enabled: true },
  acidCat: {
    catalog: "catalog.acidcat.json",
  },
  modules: [acidCatModule],
});
