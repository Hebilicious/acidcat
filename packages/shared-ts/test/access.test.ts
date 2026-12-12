import assert from "node:assert/strict";
import { test } from "node:test";
import { callFailure, isAccess } from "@acid-cat/spec-ts";
import { authorization } from "../src/access.ts";
import fixture from "./fixtures/access-cases.json" with { type: "json" };

test("scope decisions and resolver counts agree with the access model", () => {
  assert.ok(isAccess(fixture.access));
  for (const item of fixture.cases) {
    let calls = 0;
    const resolve = (value: string) => () => {
      calls++;
      if (value === "allow") return undefined;
      assert.ok(value === "unauthenticated" || value === "forbidden");
      return callFailure(value, value);
    };
    const check = authorization({
      scopes: ["member", "editor", "owner"],
      resolveScopes: { member: resolve(item.member), editor: resolve(item.editor), owner: resolve(item.owner) },
      guards: { change: [() => undefined, () => callFailure("rate-limited", "Slow down."), () => assert.fail()] },
    }, undefined);
    assert.equal(check(fixture.access)?.kind ?? "allow", item.result);
    assert.equal(check(fixture.access, "change")?.kind, item.result === "allow" ? "rate-limited" : item.result);
    assert.equal(calls, item.calls);
  }
});
