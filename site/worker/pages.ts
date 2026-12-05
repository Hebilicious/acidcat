import type { RouteHandler } from "vaporpress/vite";
import { isPagePath, linkHeader } from "./discovery.ts";

interface Assets {
  readonly fetch: (request: Request) => Promise<Response>;
}

const hasAssets = (env: unknown): env is { readonly ASSETS: Assets } =>
  typeof env === "object" && env !== null && "ASSETS" in env && typeof env.ASSETS === "object" && env.ASSETS !== null && "fetch" in env.ASSETS && typeof env.ASSETS.fetch === "function";

const pages: RouteHandler = async (request, { env }) => {
  const path = new URL(request.url).pathname;
  if (!hasAssets(env) || (request.method !== "GET" && request.method !== "HEAD") || !isPagePath(path)) return undefined;
  const html = await env.ASSETS.fetch(request);
  const response = new Response(html.body, html);
  response.headers.set("Vary", "Accept");
  if (html.status === 200) response.headers.set("Link", linkHeader(path));
  return response;
};

export default pages;
