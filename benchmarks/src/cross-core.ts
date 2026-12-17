import { readFileSync } from "node:fs";
import { Layer, Effect, Scope } from "effect";
import * as Remote from "@acid-cat/core-effect/Remote";
import { serve } from "@acid-cat/core-effect/NodeCapnp";
import { refuse } from "@acid-cat/core-ts";
import { parseCapnpBindings } from "@acid-cat/core-ts/capnp";
import { serveCapnp } from "@acid-cat/core-ts/node-capnp";
import { fixture as effectFixture } from "../../packages/core-effect/test/fixture-skills.ts";
import { fixtureLayer } from "../../packages/core-effect/test/fixture.ts";
import { fixture as tsFixture } from "../../packages/core-ts/test/fixture-skills.ts";
import { options } from "../../packages/core-ts/test/fixture.ts";

const [, , core, path] = process.argv;
if (!path) throw new Error("Supply a fixture bindings file.");
const bindings = parseCapnpBindings(readFileSync(path, "utf8"));
const common = { bindings, mode: "gate", target: "api", hostname: "127.0.0.1", port: 0 } as const;
const authorized = (headers: Headers) => headers.get("authorization") === "Bearer conform-token";

if (core === "TypeScript") {
  const { toJsonSchema, context } = options();
  const server = await serveCapnp(tsFixture, {
    ...common, toJsonSchema,
    createContext: (req) => authorized(req.headers) ? context : refuse(401, "Invalid token."),
  });
  console.log(server.address);
} else if (core === "Effect") {
  const gate = Layer.unwrap(Effect.gen(function* () {
    const req = yield* Remote.IncomingRequest;
    if (!authorized(req.headers)) return yield* Remote.refuse(401, "Invalid token.");
    return fixtureLayer;
  }));
  const scope = Effect.runSync(Scope.make());
  const server = await Effect.runPromise(
    serve(effectFixture, gate, { ...common, services: "per-request" }).pipe(Scope.provide(scope)),
  );
  console.log(server.address);
} else {
  throw new Error("Choose TypeScript or Effect.");
}
