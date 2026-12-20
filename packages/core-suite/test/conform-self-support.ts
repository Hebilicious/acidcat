import assert from "node:assert/strict";
import { after, before } from "node:test";

import type { Check } from "@acid-cat/toolkit";

import { startBrokenFixture } from "./broken-fixture.ts";
import type { BrokenFixture } from "./broken-fixture.ts";

export const DEADLINE = 10_000;
export const TIMEOUT = 120_000;
export const DID_NOT_SETTLE = new RegExp(`^did not settle within ${DEADLINE} ms`);

export const formatFailures = (results: readonly Check[]): string =>
  results
    .filter((result) => !result.passed)
    .map((result) => `${result.surface}: ${result.name}: ${result.detail}`)
    .join("\n");

export function assertFailedChecks(results: readonly Check[], expected: readonly string[]): readonly Check[] {
  const failed = results.filter((result) => !result.passed);
  assert.deepEqual(
    failed.map((result) => `${result.surface}: ${result.name}`).sort(),
    [...expected].sort(),
    formatFailures(failed),
  );
  assert.deepEqual(results.filter((result) => result.warning === true), []);
  return failed;
}

export function useBrokenFixture(): () => BrokenFixture {
  let broken: BrokenFixture | undefined;

  before(async () => {
    broken = await startBrokenFixture();
  });

  after(async () => {
    await broken?.close();
  });

  return () => {
    if (broken === undefined) throw new Error("the broken fixture did not start");
    return broken;
  };
}
