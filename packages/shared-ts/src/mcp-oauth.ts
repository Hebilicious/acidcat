import { accessScopes, MCP_OAUTH_PATH, mcpToolName } from "@acid-cat/spec-ts";
import type { Access, McpServerCardSettings } from "@acid-cat/spec-ts";

export interface McpOAuth {
  readonly resource: string;
  readonly authorizationServers: readonly string[];
}

interface Operation {
  readonly id: string;
  readonly audience: readonly string[];
  readonly access?: Access | undefined;
}

function https(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || /[?#]/u.test(value)) throw new TypeError("Give an HTTPS URL without credentials, query or fragment.");
  return url;
}

export function oauthCard(card: McpServerCardSettings | false | undefined, oauth?: McpOAuth) {
  if (card === false || oauth === undefined) return card;
  if (card?.url !== undefined && card.url !== oauth.resource) throw new TypeError("The Server Card URL must match the OAuth resource.");
  return { ...card, url: oauth.resource };
}

export function mcpOAuth(
  app: { readonly scopes?: readonly string[] | undefined; readonly capabilities: readonly Operation[]; readonly events?: readonly Operation[] | undefined },
  options: { readonly oauth?: McpOAuth | undefined; readonly target?: string | undefined },
) {
  if (options.oauth === undefined) return undefined;
  const { resource, authorizationServers } = options.oauth;
  const url = https(resource);
  if (authorizationServers.length === 0) throw new TypeError("Give at least one authorization server.");
  for (const issuer of authorizationServers) https(issuer);
  const path = MCP_OAUTH_PATH + url.pathname.replace(/\/$/u, "");
  const base = `Bearer resource_metadata="${url.origin}${path}"`;
  const used = new Set<string>();
  const challenges = new Map<string, string>();
  for (const [operation, wireName] of [
    ...app.capabilities.map((op) => [op, mcpToolName(op.id)] as const),
    ...(app.events ?? []).map((op) => [op, op.id] as const),
  ]) {
    if (!operation.audience.includes(options.target ?? "mcp") || operation.access === undefined) continue;
    const names = new Set(accessScopes(operation.access));
    for (const name of names) used.add(name);
    const scopes = app.scopes?.filter((name) => names.has(name)) ?? [];
    if (scopes.length > 0 && !hasAlternatives(operation.access)) challenges.set(wireName, `${base}, scope="${scopes.join(" ")}"`);
  }
  const supported = app.scopes?.filter((name) => used.has(name)) ?? [];
  if (supported.some((name) => !/^[A-Za-z0-9._:-]+$/u.test(name))) throw new TypeError("Invalid OAuth scope.");
  const metadata = { resource, authorization_servers: authorizationServers, ...(supported.length === 0 ? {} : { scopes_supported: supported }) };
  return {
    discover(request: Request) {
      const { pathname } = new URL(request.url);
      if (pathname !== path && pathname !== MCP_OAUTH_PATH) return undefined;
      const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "Content-Type" };
      if (request.method === "GET") return Response.json(metadata, { headers });
      return new Response(null, { status: request.method === "OPTIONS" ? 204 : 405, headers });
    },
    challenge(request: Request, response: Response) {
      if (response.status !== 401) return response;
      const headers = new Headers(response.headers);
      headers.set("WWW-Authenticate", challenges.get(request.headers.get("Mcp-Name") ?? "") ?? base);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    },
  };
}

function hasAlternatives(access: Access): boolean {
  return typeof access !== "string" && ("any" in access || access.all.some(hasAlternatives));
}
