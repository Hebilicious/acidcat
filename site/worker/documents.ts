import type { RouteHandler } from "vaporpress/vite";
import { aiCatalog, API_BASE, apiCatalog } from "./discovery.ts";

const json = (body: object, contentType: string): Response =>
  new Response(`${JSON.stringify(body, null, 2)}\n`, {
    headers: { "Content-Type": contentType, "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" },
  });

const documents: RouteHandler = (request) => {
  const url = new URL(request.url);
  if (url.pathname === "/.well-known/api-catalog") return json(apiCatalog(url.origin), "application/linkset+json");
  if (url.pathname === "/.well-known/ai-catalog.json") return json(aiCatalog(url.origin), "application/ai-catalog+json");
  if (request.method === "GET" || request.method === "HEAD") return Response.redirect(new URL(`${API_BASE}/capabilities`, url).href, 302);
  return undefined;
};

export default documents;
