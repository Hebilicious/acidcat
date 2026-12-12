import { run } from "./driver.ts";
import { createSession, defineApp, defineCapability, forwardRest, httpHandler, mcpHandler, verdict, renderCatalog } from "@acid-cat/core-ts";
import { application, declarations, plot0List } from "../../.out/cores/ts.ts";

const start = performance.now();
const local = defineApp({ ...application, capabilities: [defineCapability({ ...plot0List, run: () => verdict.positive(null) })] });
const unexpected = (): never => { throw new Error("unexpected call"); };
const provider = { capabilities: unexpected, invoke: unexpected, subscribe: unexpected };
const app = forwardRest(local, declarations, () => provider);
const initMs = performance.now() - start;
const options = { context: {}, allowedOrigins: [] };
const render = () => renderCatalog(app);
const open = () => createSession(app, { target: "api", ...options });
const routes = () => ({
  "/mcp": mcpHandler(app, { ...options, name: "seed", version: "1" }),
  "/": httpHandler(app, options),
});

await run(initMs, open, render, routes);
