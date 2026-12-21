import { writeFile } from "node:fs/promises";
import { canonicalText } from "@acid-cat/catalog";

export const catalogPath = new URL("../../../acidcatgen/site.acidcat.json", import.meta.url);
const workerPath = new URL("../../../node_modules/.vaporpress/worker/worker.js", import.meta.url);

const hasFetch = (module: unknown): module is { readonly default: { readonly fetch: (request: Request) => Promise<Response> } } =>
  typeof module === "object" && module !== null && "default" in module && typeof module.default === "object" && module.default !== null && "fetch" in module.default && typeof module.default.fetch === "function";

export const builtCatalog = async (): Promise<string> => {
  const worker: unknown = await import(workerPath.href);
  if (!hasFetch(worker)) throw new Error(`${workerPath.pathname} has no fetch handler. Run moon run site:build first.`);
  const response = await worker.default.fetch(new Request("https://acidcat.example/api/catalog"));
  if (!response.ok) throw new Error(`/api/catalog answered ${response.status}.`);
  const catalog: unknown = await response.json();
  return canonicalText(catalog);
};

if (import.meta.main) await writeFile(catalogPath, await builtCatalog());
