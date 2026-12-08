export const MCP_PATH = "/mcp";
export const API_BASE = "/api";
const SERVER_CARD_PATH = `${MCP_PATH}/server-card`;
export const SKILLS_INDEX_PATH = "/.well-known/agent-skills/index.json";

export const linkHeader = (markdown: string | undefined): string =>
  [
    `</.well-known/api-catalog>; rel="api-catalog"`,
    `<${API_BASE}/catalog>; rel="service-desc"; type="application/json"`,
    `<${SERVER_CARD_PATH}>; rel="service-desc"; type="application/mcp-server-card+json"`,
    `</docs/>; rel="service-doc"; type="text/html"`,
    `</llms.txt>; rel="describedby"; type="text/plain"`,
    `<${SKILLS_INDEX_PATH}>; rel="describedby"; type="application/json"`,
    `</sitemap-index.xml>; rel="sitemap"; type="application/xml"`,
    ...(markdown === undefined ? [] : [`<${markdown}>; rel="alternate"; type="text/markdown"`]),
  ].join(", ");

export const markdownPath = (path: string): string => `${path.endsWith("/") ? path : `${path}/`}index.md`;

export const isPagePath = (path: string): boolean => !/\.[a-z0-9]+$/i.test(path) && !path.startsWith("/.well-known/");

/** The API Catalog of RFC 9727. */
export const apiCatalog = (origin: string): object => ({
  linkset: [
    {
      anchor: `${origin}${API_BASE}`,
      "service-desc": [{ href: `${origin}${API_BASE}/catalog`, type: "application/json" }],
      "service-doc": [{ href: `${origin}/spec/surfaces/http/`, type: "text/html" }],
    },
    {
      anchor: `${origin}${MCP_PATH}`,
      "service-desc": [{ href: `${origin}${SERVER_CARD_PATH}`, type: "application/mcp-server-card+json" }],
      "service-doc": [{ href: `${origin}/spec/surfaces/mcp/`, type: "text/html" }],
    },
  ],
});

/** The AI Catalog of Agentic Resource Discovery. */
export const aiCatalog = (origin: string): object => {
  const host = new URL(origin).hostname;
  return {
    specVersion: "1.0",
    host: { displayName: "AcidCat", identifier: origin },
    entries: [
      {
        identifier: `urn:air:${host}:server:acidcat-site`,
        displayName: "AcidCat site",
        description: "Read the documentation, the specification and the packages of AcidCat.",
        type: "application/mcp-server-card+json",
        url: `${origin}${SERVER_CARD_PATH}`,
        representativeQueries: ["What is an AcidCat catalog?", "How do I serve a capability over MCP with AcidCat?", "Which AcidCat packages exist?"],
      },
      {
        identifier: `urn:air:${host}:skill:acid-cat`,
        displayName: "acid-cat agent skill",
        description: "Tells a coding agent how to build an application with AcidCat.",
        type: "application/gzip",
        url: `${origin}/.well-known/agent-skills/acid-cat.tar.gz`,
        representativeQueries: ["Add a capability to an AcidCat catalog", "Expose my application to agents through MCP and WebMCP"],
      },
    ],
  };
};
