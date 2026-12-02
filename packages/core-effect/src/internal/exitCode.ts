import { Context } from "effect";

export const KeepWrittenExitCode = Context.Reference<(code: number) => void>("@acid-cat/core-effect/Cli/KeepWrittenExitCode", { defaultValue: () => () => {} });
