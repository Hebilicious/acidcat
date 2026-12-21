import { check, checkMcpSkills } from "@acid-cat/toolkit";
import type { Catalog } from "@acid-cat/toolkit";

const [url, text, target] = process.argv.slice(2);
if (url === undefined || text === undefined || target === undefined) throw new TypeError("Give the URL of the MCP server, the catalog and the target.");
const catalog: unknown = JSON.parse(text);
const isCatalog = (value: unknown): value is Catalog => check(value).errors.length === 0;
if (!isCatalog(catalog)) throw new TypeError(`The catalog does not conform: ${check(catalog).errors.join("; ")}`);
if (process.argv[5] === "aircon") {
  const { assertMcpAccess, mcpCaller } = await import("../examples/aircon/test/mcp-access.ts");
  await assertMcpAccess(mcpCaller(url));
}
process.stdout.write(JSON.stringify(await checkMcpSkills(url, catalog, target)));
