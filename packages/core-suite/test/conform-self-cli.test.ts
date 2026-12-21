import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";

import { conform } from "@acid-cat/toolkit";

import { coreSuite } from "../src/index.ts";
import { bundledProgram } from "./bundled-program.ts";
import { assertFailedChecks, DEADLINE, DID_NOT_SETTLE, TIMEOUT, useBrokenFixture } from "./conform-self-support.ts";

describe("acid-cat conform and core-suite fail CLI faults, and return", () => {
  const fixture = useBrokenFixture();

  test("without-marker fails the CLI interrupt check with the marker wait detail, and goes on", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, cli: server.cliArgs("without-marker"), deadline: DEADLINE });
    const [interrupt] = assertFailedChecks(results, ["cli: an interrupt cancels the call with exit code 130"]);
    assert.ok(interrupt !== undefined);
    assert.match(interrupt.detail ?? "", new RegExp(`${DID_NOT_SETTLE.source}: waiting until the call writes its marker file`));
    const afterInterrupt = results.slice(results.indexOf(interrupt) + 1);
    assert.ok(afterInterrupt.length > 0, "the checks after the interrupt check run");
  });

  describe("isolated CLI fault checks", { concurrency: 2 }, () => {
    test("optional-required-repeated-flag fails only the required repeated CLI flag check", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const results = await conform({ signal: t.signal, cli: server.cliArgs("optional-required-repeated-flag") });
      assertFailedChecks(results, [
        "cli: a required repeated flag must occur at least once, and gives its items",
      ]);
    });

    test("forwarded-bad-cursor-sends-request fails only the forwarded bad-cursor check", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const results = await coreSuite({
        signal: t.signal,
        forwardedCli: server.forwardedCliArgs("forwarded-bad-cursor-sends-request"),
      });
      assertFailedChecks(results, [
        "cli forwarded: a cursor that cannot be a header value is invalid-input, with exit code 3, and sends no request",
      ]);
    });

    test("blocking-ignores-second-interrupt fails only the second-interrupt checks", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const results = await coreSuite({
        signal: t.signal,
        cliBlocking: server.cliBlockingArgs("blocking-ignores-second-interrupt"),
        deadline: DEADLINE,
      });
      assertFailedChecks(results, [
        "cli blocking: a blocking call exits immediately with 130 on a second interrupt",
        "cli blocking: a blocking watch exits immediately with 130 on a second interrupt",
      ]);
    });

    test("core-suite CLI flag validation rejects invalid flag combinations and unknown flags", () => {
      const main = bundledProgram("src/main.ts");
      const cases: readonly (readonly [args: readonly string[], pattern: RegExp])[] = [
        [[], /Give at least one check/],
        [["--context-http", "http://127.0.0.1:1/api"], /--context-token and --context-caller whenever --context-http or --context-mcp/],
        [["--context-token", "tok"], /--context-token and --context-caller need --context-http or --context-mcp/],
        [["--no-such-flag"], /--no-such-flag|Unrecognized|unknown/i],
      ];
      for (const [args, pattern] of cases) {
        const result = spawnSync(process.execPath, [main, ...args], { encoding: "utf-8" });
        assert.equal(result.status, 1, `expected exit 1 for ${args.join(" ")}, got ${result.status}`);
        assert.match(result.stderr, pattern, `unexpected stderr for ${args.join(" ")}: ${result.stderr}`);
      }
    });
  });
});
