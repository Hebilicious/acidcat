import { parseJson } from "../json.ts";
import { Checks, expect, expectEqual } from "./check.ts";
import { entriesOf, genericCommandsOf, occurrencesIn, runners } from "./cli.ts";
import type { Run } from "./cli.ts";
import { Sessions } from "./lifecycle.ts";

const GENERIC = "spec/surfaces/cli.md#generic-commands";

const RAW = '{"a":[1,"two"]}';

function expectText(result: Run, what: string): string {
  expectEqual(result.code, 0, `exit code of ${what}, with standard error ${JSON.stringify(result.stderr)}`);
  return result.stdout;
}

export async function checkCliTargets(commandBeforeTarget: readonly string[], options: { readonly deadline: number; readonly signal?: AbortSignal | undefined }): Promise<Checks> {
  const checks = new Checks("cli targets", options.deadline, options.signal);
  const sessions = new Sessions();
  const renamed = runners([...commandBeforeTarget, "cli-renamed"], sessions);
  const hidden = runners([...commandBeforeTarget, "cli-hidden"], sessions);
  const bare = runners([...commandBeforeTarget, "cli-bare"], sessions);

  const expectUnknown = async (runs: readonly Promise<Run>[]) => {
    for (const { code, stdout } of await Promise.all(runs)) {
      expectEqual(code, 2, "exit code");
      expectEqual(stdout, "", "standard output");
    }
  };
  const usagesOf = (listing: Run): ReadonlyMap<string, string> =>
    new Map(entriesOf(expectText(listing, "the list")).map(({ id, usage }) => [id, String(usage).split(" ").slice(1).join(" ")]));

  await checks.concurrently((check) => {
    check("a generic command with a new name works with that name, and its first name is unknown", GENERIC, async (signal) => {
      const [called, listed, followed] = await Promise.all([
        renamed.call(signal, "call", "fixture.raw", RAW),
        renamed.run(signal, "ls"),
        renamed.watch(signal, "follow", "fixture.ticks", "--count", "1"),
      ]);
      expectEqual(parseJson(expectText(called, "call")), parseJson(RAW), "standard output of call");
      expectEqual([...usagesOf(listed).keys()].sort(), ["fixture.raw", "fixture.ticks"], "the ids of the list");
      expectEqual(occurrencesIn(expectText(followed, "follow"), "fixture.ticks").map(({ data }) => data), [{ n: 1 }], "the data of the occurrences");
      await expectUnknown([
        renamed.run(signal, "callCapability", "fixture.raw", RAW),
        renamed.run(signal, "listCatalog"),
        renamed.run(signal, "watchEvent", "fixture.ticks", "--count", "1"),
      ]);
      expectEqual((await renamed.run(signal, "follow")).code, 3, "the exit code of follow with no id");
    });
    check("each usage and help has the new names of the generic commands", GENERIC, async (signal) => {
      const [help, listed, raw, ticks] = await Promise.all([
        renamed.run(signal, "--help"),
        renamed.run(signal, "ls"),
        renamed.run(signal, "fixture", "raw", "--help"),
        renamed.run(signal, "follow", "fixture.ticks", "--help"),
      ]);
      expectEqual(genericCommandsOf(expectText(help, "--help")), ["call", "ls", "follow"], "the generic commands of the help");
      const usages = usagesOf(listed);
      expectEqual(usages.get("fixture.raw"), "call fixture.raw '<json>'", "the usage of fixture.raw");
      const usage = usages.get("fixture.ticks") ?? "";
      expect(usage.startsWith("follow fixture.ticks --count <integer> "), `the usage of fixture.ticks must start with its new command, got ${JSON.stringify(usage)}`);
      expect(expectText(raw, "fixture raw --help").includes(" call fixture.raw '<json>'\n"), `the help of fixture.raw must have its new command, got ${JSON.stringify(raw.stdout)}`);
      expect(expectText(ticks, "follow --help").includes(" follow fixture.ticks --count <integer> [flags]\n"), `the help of fixture.ticks must have its new command, got ${JSON.stringify(ticks.stdout)}`);
    });
    check("with help: false, the help leaves out the generic commands, and they work", GENERIC, async (signal) => {
      const [help, called, listed] = await Promise.all([
        hidden.run(signal, "--help"),
        hidden.call(signal, "callCapability", "fixture.raw", RAW),
        hidden.run(signal, "listCatalog"),
      ]);
      const text = expectText(help, "--help");
      for (const word of ["Generic commands:", "callCapability", "listCatalog", "watchEvent"]) expect(!text.includes(word), `the help must not have ${word}`);
      expectEqual(parseJson(expectText(called, "callCapability")), parseJson(RAW), "standard output of callCapability");
      const usage = usagesOf(listed).get("fixture.ticks") ?? "";
      expect(usage.startsWith("ticks --count <integer> "), `with no watchEvent, the usage of an event must be the usage of its alias, got ${JSON.stringify(usage)}`);
      await expectUnknown([hidden.run(signal, "watchEvent", "fixture.ticks", "--count", "1")]);
    });
    check("with generic: false, each generic command is unknown, and each id has a command", GENERIC, async (signal) => {
      await expectUnknown([
        bare.run(signal, "callCapability", "fixture.raw", RAW),
        bare.run(signal, "listCatalog"),
        bare.run(signal, "watchEvent", "fixture.ticks", "--count", "1"),
        bare.run(signal, ""),
      ]);
      const [help, rawHelp, raw, ticks] = await Promise.all([
        bare.run(signal, "--help"),
        bare.run(signal, "fixture", "raw", "--help"),
        bare.call(signal, "raw", RAW),
        bare.watch(signal, "ticks", "--count", "1"),
      ]);
      expect(!expectText(help, "--help").includes("Generic commands:"), "the help must have no section of the generic commands");
      expect(expectText(rawHelp, "fixture raw --help").includes(" raw '<json>'\n"), `with no callCapability, the help of fixture.raw must have its alias, got ${JSON.stringify(rawHelp.stdout)}`);
      expectEqual(parseJson(expectText(raw, "raw")), parseJson(RAW), "standard output of raw");
      expectEqual(occurrencesIn(expectText(ticks, "ticks"), "fixture.ticks").map(({ data }) => data), [{ n: 1 }], "the data of the occurrences");
    });
  });
  await sessions.check(checks);
  return checks;
}
