import { DEADLINE } from "@acid-cat/toolkit/conform-primitives";
import type { Check } from "@acid-cat/toolkit/conform-primitives";

import { checkCliBlocking } from "./cli-blocking.ts";
import { checkForwarding } from "./forwarding.ts";
import { checkLanguage } from "./language.ts";
import { checkRequestContext } from "./request-context.ts";
import type { RequestContextOptions } from "./request-context.ts";

export { DEADLINE } from "@acid-cat/toolkit/conform-primitives";
export type { Check } from "@acid-cat/toolkit/conform-primitives";
export type { RequestContextOptions } from "./request-context.ts";

export interface CoreSuiteOptions {
  /** The command that starts the forwarded command line, invoked as `[...forwardedCli, upstreamUrl, ...args]`. */
  readonly forwardedCli?: readonly string[] | undefined;
  /** The command that starts the blocking CLI fixture for interrupt grace and second-interrupt checks. */
  readonly cliBlocking?: readonly string[] | undefined;
  /** The command that starts a language-surface JSON-lines adapter on stdin and stdout. */
  readonly language?: readonly string[] | undefined;
  /** Per-request context surfaces to test with a bearer token and expected caller name. */
  readonly requestContext?: RequestContextOptions | undefined;
  /**
   * The time, in milliseconds, that each check has to settle. A check that does not settle in this time fails. The
   * default is `DEADLINE`, 30 seconds.
   */
  readonly deadline?: number | undefined;
  /**
   * When it aborts, coreSuite stops: each check that runs stops as at its deadline and cleans up, no other check and no
   * other surface starts, and the promise rejects with the reason of the signal.
   */
  readonly signal?: AbortSignal | undefined;
}

/** Run the contributor multi-core checks selected by the options. */
export async function coreSuite(options: CoreSuiteOptions): Promise<readonly Check[]> {
  const deadline = options.deadline ?? DEADLINE;
  const { signal } = options;
  const results: Check[] = [];
  signal?.throwIfAborted();
  if (options.forwardedCli !== undefined) {
    results.push(...(await checkForwarding(options.forwardedCli, { deadline, signal })).results);
    signal?.throwIfAborted();
  }
  if (options.cliBlocking !== undefined) {
    results.push(...(await checkCliBlocking(options.cliBlocking, { deadline, signal })).results);
    signal?.throwIfAborted();
  }
  if (options.language !== undefined) {
    for (const checks of await checkLanguage(options.language, { deadline, signal })) results.push(...checks.results);
    signal?.throwIfAborted();
  }
  if (options.requestContext !== undefined) {
    for (const checks of await checkRequestContext(options.requestContext, { deadline, signal })) results.push(...checks.results);
    signal?.throwIfAborted();
  }
  return results;
}
