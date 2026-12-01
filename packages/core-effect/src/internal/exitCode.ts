import { Context } from "effect";

/**
 * Takes the exit code of the outcome of a call that the command line wrote. `NodeCli` keeps it, and exits with it when
 * an interrupt ended the program after the outcome was written.
 */
export const KeepExitCode = Context.Reference<(code: number) => void>("@acid-cat/core-effect/Cli/KeepExitCode", { defaultValue: () => () => {} });
