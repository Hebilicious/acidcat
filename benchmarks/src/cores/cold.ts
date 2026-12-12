import assert from "node:assert/strict";
import { resolve } from "node:path";

assert(global.gc);
const bundle = resolve("bundle.mjs");
global.gc();
const heap = process.memoryUsage().heapUsed;
const start = performance.now();
const catalog: unknown = await import(bundle);
const elapsed = performance.now() - start;
global.gc();
const retained = process.memoryUsage().heapUsed - heap;
assert(catalog && typeof catalog === "object" && "declarations" in catalog);
const { declarations } = catalog;
assert(declarations && typeof declarations === "object" && "capabilities" in declarations);
assert(Array.isArray(declarations.capabilities) && declarations.capabilities.length === 90);
console.log(elapsed, retained / 1024);
