import { join } from "node:path";
import { acidcat, readSkills } from "vaporpress/vite";
import type { VaporpressPlugin } from "vaporpress/vite";

export const agentPlugin = async (repositoryRoot: string): Promise<VaporpressPlugin> =>
  acidcat({
    capabilities: "src/lib/agent/capabilities.ts",
    skills: await readSkills(join(repositoryRoot, "skills")),
    name: "acidcat-site",
    serviceDocs: { site: "/docs/", http: "/spec/surfaces/http/", mcp: "/spec/surfaces/mcp/" },
    aiCatalog: {
      host: "AcidCat",
      server: {
        displayName: "AcidCat site",
        description: "Read the documentation, the specification and the packages of AcidCat.",
        representativeQueries: ["What is an AcidCat catalog?", "How do I serve a capability over MCP with AcidCat?", "Which AcidCat packages exist?"],
      },
      skills: {
        "acid-cat": {
          displayName: "acid-cat agent skill",
          description: "Tells a coding agent how to build an application with AcidCat.",
          representativeQueries: ["Add a capability to an AcidCat catalog", "Expose my application to agents through MCP and WebMCP"],
        },
      },
    },
  });
