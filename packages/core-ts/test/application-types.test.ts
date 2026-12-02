import { test } from "node:test";

import { createSession, defineApp, defineCapability, ok } from "../src/index.ts";

test("a capability that does not know the context of its application cannot give another context to it", () => {
  const serving = defineCapability({
    id: "serving.open",
    description: "Open a session of the application of the session.",
    audience: ["app"],
    run: (_input, { application }) => {
      // @ts-expect-error The context of the application is not known here, so a capability can give only the context of the session.
      application.use((served) => createSession(served, { target: "app", context: { name: 42 } }));
      return ok(null);
    },
  });
  const named = defineApp<{ readonly name: string }>({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [serving] });
  void named;
});
