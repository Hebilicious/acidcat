import { resolve } from "node:path";

const server = resolve("server.mjs");
performance.mark("loading");
await import(server);
