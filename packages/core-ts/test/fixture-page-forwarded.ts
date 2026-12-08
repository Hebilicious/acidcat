import { createSession, httpClient, installWebMcp } from "../src/index.ts";
import { forwardedFixture, options } from "./fixture.ts";

const session = createSession(forwardedFixture(httpClient(`${location.origin}/api`)), { target: "app", ...options() });
installWebMcp(session);
