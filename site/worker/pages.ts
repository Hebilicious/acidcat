import type { RouteHandler } from "vaporpress/vite";
import { isPagePath, linkHeader, markdownPath } from "./discovery.ts";

interface Assets {
  readonly fetch: (request: Request) => Promise<Response>;
}

const hasAssets = (env: unknown): env is { readonly ASSETS: Assets } =>
  typeof env === "object" && env !== null && "ASSETS" in env && typeof env.ASSETS === "object" && env.ASSETS !== null && "fetch" in env.ASSETS && typeof env.ASSETS.fetch === "function";

const pages: RouteHandler = async (request, { env }) => {
  const url = new URL(request.url);
  if (!hasAssets(env) || (request.method !== "GET" && request.method !== "HEAD") || !isPagePath(url.pathname)) return undefined;
  const markdown = markdownPath(url.pathname);
  const [html, markdownFile] = await Promise.all([env.ASSETS.fetch(request), env.ASSETS.fetch(new Request(new URL(markdown, url), { method: "HEAD" }))]);
  if (html.status !== 200) return html;
  const response = new Response(html.body, html);
  response.headers.set("Vary", "Accept");
  response.headers.set("Link", linkHeader(markdownFile.ok ? markdown : undefined));
  return response;
};

export default pages;
