import type { Outcome } from "@acid-cat/spec-ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { serve, type WebHandler } from "@acid-cat/core-ts/node";

interface Session {
  invoke(id: string, input: unknown): Promise<Outcome<unknown, unknown>>;
  dispose(): Promise<void>;
}

async function measure(operation: () => Promise<void>) {
  const start = performance.now();
  for (let i = 0; i < 100; i++) await operation();
  return (performance.now() - start) * 10;
}

export async function run(initMs: number, open: () => Promise<Session> | Session, render: () => string,
  routes: () => { "/mcp": WebHandler & AsyncDisposable; "/": WebHandler }) {
  assert(process.argv[2]);
  const input: unknown = JSON.parse(process.argv[2]);
  const session = await open();
  async function invoke() {
    const result = await session.invoke("plot0.list", input);
    if (!("ok" in result) || !result.ok) throw new Error(JSON.stringify(result));
  }
  const first = performance.now();
  await invoke();
  const validated = performance.now();
  const startupMs = performance.measure("startup", "loading").duration;
  const firstCallMs = validated - first;
  const start = performance.now();
  const rendered = render();
  const renderMs = performance.now() - start;
  writeFileSync("rendered.json", rendered);
  const sessionUs = await measure(async () => (await open()).dispose());
  const whereUs = await measure(invoke);
  await session.dispose();
  const handlers = routes();
  const server = await serve(handlers, { port: 0 });
  console.log(JSON.stringify({ url: server.url, initMs, firstCallMs, startupMs, renderMs, sessionUs, whereUs }));
  for await (const _ of process.stdin) break;
  await server.close();
  await handlers["/mcp"][Symbol.asyncDispose]();
}
