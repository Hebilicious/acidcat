import { Effect } from "effect";

import { Http, Session, WebMcp } from "../src/index.ts";
import { forwardedFixture } from "./fixture.ts";

Effect.runFork(
  Effect.gen(function* () {
    const session = yield* Session.make(forwardedFixture(Http.client(`${location.origin}/api`)), { target: "app" });
    yield* WebMcp.install(session);
    return yield* Effect.never;
  }).pipe(Effect.scoped),
);
