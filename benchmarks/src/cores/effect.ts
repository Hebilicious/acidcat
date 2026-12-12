import { run } from "./driver.ts";
import { App, Capability, Http, Mcp, Session } from "@acid-cat/core-effect";
import { Effect, Exit, Layer, Scope } from "effect";
import { application, declarations, plot0List } from "../../.out/cores/effect.ts";

const start = performance.now();
const list = Capability.make({ ...plot0List, run: () => Effect.succeed(null) });
const unexpected = Effect.die("unexpected call");
const provider = Effect.succeed({ capabilities: unexpected, invoke: () => unexpected, subscribe: () => unexpected });
const app = App.forwardRest(App.make({ ...application, capabilities: [list] }), declarations, provider);
const initMs = performance.now() - start;
const render = () => App.render(app);
async function open() {
  const scope = Effect.runSync(Scope.make());
  const session = await Effect.runPromise(Session.make(app, { target: "api" }).pipe(Scope.provide(scope)));
  return {
    invoke: (id: string, input: unknown) => Effect.runPromise(session.invoke(id, input)),
    dispose: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
const routes = () => ({
  "/mcp": Mcp.toWebHandler(app, Layer.empty, { name: "seed", version: "1", allowedOrigins: [] }),
  "/": Http.toWebHandler(app, { allowedOrigins: [] }),
});

await run(initMs, open, render, routes);
