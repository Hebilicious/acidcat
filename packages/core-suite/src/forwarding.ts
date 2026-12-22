import { spawn } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

import { abortable, Checks, expect, expectEqual, isArrayOf, isObject, memberOf, parseJson, serve } from "@acid-cat/toolkit/conform-primitives";
import type { WebHandler } from "@acid-cat/toolkit/conform-primitives";

const RULE = "spec/surfaces/cli.md#server";
const SECRET_TOKEN = "s3cr3t-t0k3n";
const SECRET_HEADER = `Bearer ${SECRET_TOKEN}`;

interface ProcessResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

function buildEnv(authorization: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (authorization === undefined) delete env["FIXTURE_AUTHORIZATION"];
  else env["FIXTURE_AUTHORIZATION"] = authorization;
  return env;
}

function spawnForwarded(
  command: readonly string[],
  upstreamUrl: string,
  args: readonly string[],
  signal: AbortSignal,
  authorization?: string,
) {
  const [program, ...prefix] = command;
  if (program === undefined) throw new Error("the command that starts the forwarded CLI is empty");
  const child = spawn(program, [...prefix, upstreamUrl, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    env: buildEnv(authorization),
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  const kill = () => {
    child.kill("SIGKILL");
  };
  signal.addEventListener("abort", kill, { once: true });
  const done = abortable(
    new Promise<ProcessResult>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, exitSignal) => {
        signal.removeEventListener("abort", kill);
        resolve({ code, signal: exitSignal, stdout, stderr });
      });
    }),
    signal,
  );
  return { child, done };
}

const runForwarded = (
  command: readonly string[],
  upstreamUrl: string,
  args: readonly string[],
  signal: AbortSignal,
  authorization?: string,
): Promise<ProcessResult> => spawnForwarded(command, upstreamUrl, args, signal, authorization).done;

function expectNoSecret(result: ProcessResult, what: string): void {
  expect(!result.stdout.includes(SECRET_TOKEN), `${what}: stdout leaked the secret header`);
  expect(!result.stderr.includes(SECRET_TOKEN), `${what}: stderr leaked the secret header`);
}

function listEntry(stdout: string, id: string): Record<string, unknown> {
  const parsed = parseJson(stdout);
  if (!isArrayOf(parsed, isObject)) throw new Error(`listCatalog must write a JSON array of objects, got ${JSON.stringify(stdout)}`);
  const found = parsed.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`listCatalog did not include ${id}`);
  return found;
}

export async function checkForwarding(
  command: readonly string[],
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<Checks> {
  const checks = new Checks("cli forwarded", options.deadline, options.signal);

  await checks.run("a closed upstream is unavailable, with exit code 4, and the header is not written", RULE, async (signal) => {
    const closed = await serve(() => new Response(null));
    await closed.close();
    for (const args of [
      ["fixture", "echo", "--text", "hi"],
      ["callCapability", "fixture.echo", '{"text":"hi"}'],
      ["watchEvent", "fixture.ticks", "--count", "1"],
    ]) {
      const result = await runForwarded(command, closed.url, args, signal, SECRET_HEADER);
      const label = args.join(" ");
      expectEqual(result.code, 4, `exit code of ${label}`);
      expectEqual(result.stdout, "", `stdout of ${label}`);
      expectEqual(memberOf(parseJson(result.stderr), "kind"), "unavailable", `stderr kind of ${label}`);
      expectNoSecret(result, label);
    }
    const list = await runForwarded(command, closed.url, ["listCatalog"], signal, SECRET_HEADER);
    expectEqual(list.code, 0, "exit code of list");
    expectEqual(listEntry(list.stdout, "fixture.echo").available, false, "fixture.echo available on closed upstream");
    expectNoSecret(list, "list");
  });

  const brokenRoutes: Record<string, WebHandler> = {
    "/html": () => new Response("<html>Not an API</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
    "/no-ok": () => Response.json({ hello: "world" }),
    "/bad-gateway": () => new Response("Bad gateway", { status: 502 }),
    "/bad-kind": () => Response.json({ kind: "teapot", message: "Not a kind." }, { status: 400 }),
    "/not-a-list": () => Response.json({ id: "fixture.echo" }),
    "/no-reason": () => Response.json([{ id: "fixture.echo", available: true }, { id: "fixture.toggle", available: false }]),
    "/no-id": () => Response.json([{ available: true }]),
    "/not-boolean": () => Response.json([{ id: "fixture.echo", available: "yes" }]),
    "/reason-not-text": () => Response.json([{ id: "fixture.toggle", available: false, reason: 1 }]),
    "/bad-occurrence": () => new Response('event: next\ndata: {"not":"an occurrence"}\n\n', { headers: { "Content-Type": "text/event-stream" } }),
    "/no-complete": () => new Response(": only a comment\n\n", { headers: { "Content-Type": "text/event-stream" } }),
    "/json-stream": () => Response.json({ ok: true }),
  };

  await checks.run("broken upstream call and watch answers are internal, with exit code 5, and the header is not written", RULE, async (signal) => {
    const upstream = await serve(brokenRoutes);
    try {
      await Promise.all(
        ["/html", "/no-ok", "/bad-gateway", "/bad-kind"].map(async (prefix) => {
          const base = `${upstream.url}${prefix}`;
          for (const args of [
            ["fixture", "echo", "--text", "hi"],
            ["watchEvent", "fixture.ticks", "--count", "1"],
          ]) {
            const label = `${prefix} ${args.join(" ")}`;
            const result = await runForwarded(command, base, args, signal, SECRET_HEADER);
            expectEqual(result.code, 5, `exit code of ${label}`);
            expectEqual(result.stdout, "", `stdout of ${label}`);
            expectEqual(memberOf(parseJson(result.stderr), "kind"), "internal", `stderr kind of ${label}`);
            expectNoSecret(result, label);
          }
        }),
      );
    } finally {
      await upstream.close();
    }
  });

  await checks.run("broken upstream capability lists mark capabilities unavailable, and the header is not written", RULE, async (signal) => {
    const upstream = await serve(brokenRoutes);
    try {
      await Promise.all(
        ["/html", "/no-ok", "/bad-gateway", "/bad-kind", "/not-a-list", "/no-reason", "/no-id", "/not-boolean", "/reason-not-text"].map(async (prefix) => {
          const list = await runForwarded(command, `${upstream.url}${prefix}`, ["listCatalog"], signal, SECRET_HEADER);
          expectEqual(list.code, 0, `exit code of ${prefix} list`);
          expectEqual(listEntry(list.stdout, "fixture.echo").available, false, `fixture.echo available on ${prefix}`);
          expectNoSecret(list, `${prefix} list`);
        }),
      );
    } finally {
      await upstream.close();
    }
  });

  await checks.run("broken upstream event streams are internal, with exit code 5, and the header is not written", RULE, async (signal) => {
    const upstream = await serve(brokenRoutes);
    try {
      await Promise.all(
        ["/bad-occurrence", "/no-complete", "/json-stream"].map(async (prefix) => {
          const result = await runForwarded(command, `${upstream.url}${prefix}`, ["watchEvent", "fixture.ticks", "--count", "1"], signal, SECRET_HEADER);
          expectEqual(result.code, 5, `exit code of ${prefix} watch`);
          expectEqual(result.stdout, "", `stdout of ${prefix} watch`);
          expectEqual(memberOf(parseJson(result.stderr), "kind"), "internal", `stderr kind of ${prefix} watch`);
          expectNoSecret(result, `${prefix} watch`);
        }),
      );
    } finally {
      await upstream.close();
    }
  });

  await checks.run("forwarded calls, list and watch send the headers, mark unlisted capabilities unavailable, and never write the headers", RULE, async (signal) => {
    const occurrence = { eventId: "1", name: "fixture.ticks", timestamp: "2026-01-01T00:00:00.000Z", data: { n: 1 }, cursor: "1" };
    const seen: { readonly path: string; readonly authorization: string | null }[] = [];
    const upstream = await serve(async (request) => {
      const path = new URL(request.url).pathname;
      seen.push({ path, authorization: request.headers.get("Authorization") });
      if (request.method === "GET" && path === "/capabilities") {
        return Response.json([
          { id: "fixture.echo", available: true },
          { id: "fixture.toggle", available: false, reason: "Off." },
        ]);
      }
      if (request.method === "POST" && path === "/capabilities/fixture.echo") {
        const body = parseJson(await request.text());
        return Response.json({ ok: true, value: { text: memberOf(body, "text") } });
      }
      if (request.method === "POST" && path === "/capabilities/fixture.crash") {
        return Response.json({ kind: "internal", message: "The capability failed." }, { status: 500 });
      }
      if (request.method === "POST" && path === "/events/fixture.ticks") {
        const stream = `event: next\ndata: ${JSON.stringify(occurrence)}\n\nevent: error\ndata: {"kind":"internal","message":"The event failed."}\n\n`;
        return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response(null, { status: 404 });
    });
    try {
      const echo = await runForwarded(command, upstream.url, ["fixture", "echo", "--text", "hi"], signal, SECRET_HEADER);
      expectEqual(echo.code, 0, "exit code of fixture echo");
      expectEqual(parseJson(echo.stdout), { text: "hi" }, "stdout of fixture echo");
      expectEqual(echo.stderr, "", "stderr of fixture echo");
      expectNoSecret(echo, "fixture echo");

      const crash = await runForwarded(command, upstream.url, ["fixture", "crash"], signal, SECRET_HEADER);
      expectEqual(crash.code, 5, "exit code of fixture crash");
      expectEqual(crash.stdout, "", "stdout of fixture crash");
      expectEqual(memberOf(parseJson(crash.stderr), "kind"), "internal", "stderr kind of fixture crash");
      expectNoSecret(crash, "fixture crash");

      const list = await runForwarded(command, upstream.url, ["listCatalog"], signal, SECRET_HEADER);
      expectEqual(list.code, 0, "exit code of list");
      expectEqual(listEntry(list.stdout, "fixture.echo").available, true, "fixture.echo available");
      const toggle = listEntry(list.stdout, "fixture.toggle");
      expectEqual(toggle.available, false, "fixture.toggle available");
      expectEqual(toggle.reason, "Off.", "fixture.toggle reason");
      expectEqual(listEntry(list.stdout, "fixture.refuse").available, false, "unlisted fixture.refuse available");
      expectNoSecret(list, "list");

      const watch = await runForwarded(command, upstream.url, ["watchEvent", "fixture.ticks", "--count", "1"], signal, SECRET_HEADER);
      expectEqual(watch.code, 5, "exit code of watch");
      const watchOut = parseJson(watch.stdout);
      expect(isDeepStrictEqual(watchOut, occurrence), `stdout of watch: expected ${JSON.stringify(occurrence)}, got ${JSON.stringify(watchOut)}`);
      const watchErr = parseJson(watch.stderr);
      const expectedErr = { kind: "internal", message: "The event failed." };
      expect(isDeepStrictEqual(watchErr, expectedErr), `stderr of watch: expected ${JSON.stringify(expectedErr)}, got ${JSON.stringify(watchErr)}`);
      expectNoSecret(watch, "watch");

      expectEqual(
        seen.map((entry) => entry.path),
        ["/capabilities/fixture.echo", "/capabilities/fixture.crash", "/capabilities", "/events/fixture.ticks"],
        "recorded upstream request paths",
      );
      expect(
        seen.every((entry) => entry.authorization === SECRET_HEADER),
        `every upstream request must receive Authorization header, got ${JSON.stringify(seen)}`,
      );
    } finally {
      await upstream.close();
    }
  });

  if (process.platform !== "win32") {
    await checks.run("an interrupt during forwarded list, call or watch exits with 130 and aborts the upstream request", RULE, async (signal) => {
      const cases = [
        { args: ["listCatalog"], isWatch: false },
        { args: ["fixture", "echo", "--text", "hi"], isWatch: false },
        { args: ["watchEvent", "fixture.ticks", "--count", "1"], isWatch: true },
      ] as const;
      for (const { args, isWatch } of cases) {
        const arrived = Promise.withResolvers<void>();
        const aborted = Promise.withResolvers<void>();
        const release = new AbortController();
        const upstream = await serve((request) =>
          new Promise<Response>((resolve) => {
            const finish = () => resolve(new Response(null));
            request.signal.addEventListener(
              "abort",
              () => {
                aborted.resolve();
                finish();
              },
              { once: true },
            );
            release.signal.addEventListener("abort", finish, { once: true });
            arrived.resolve();
          }),
        );
        try {
          const { child, done } = spawnForwarded(command, upstream.url, args, signal);
          await abortable(arrived.promise, signal);
          child.kill("SIGINT");
          const result = await done;
          await abortable(aborted.promise, signal);
          const label = args.join(" ");
          expectEqual(result.code, 130, `exit code of ${label}`);
          expectEqual(result.signal, null, `signal of ${label}`);
          expectEqual(result.stdout, "", `stdout of ${label}`);
          if (isWatch) {
            expectEqual(result.stderr, "", `stderr of ${label}`);
          } else {
            expectEqual(memberOf(parseJson(result.stderr), "kind"), "cancelled", `stderr kind of ${label}`);
          }
        } finally {
          release.abort();
          await upstream.close();
        }
      }
    });
  }

  await checks.run("a cursor that cannot be a header value is invalid-input, with exit code 3, and sends no request", RULE, async (signal) => {
    let requests = 0;
    const upstream = await serve(() => {
      requests += 1;
      return new Response(null);
    });
    try {
      for (const cursor of ["a→b", "a\nb", "a\rb"]) {
        const result = await runForwarded(command, upstream.url, ["watchEvent", "fixture.ticks", "--count", "1", "--cursor", cursor], signal);
        expectEqual(result.code, 3, `exit code for cursor ${JSON.stringify(cursor)}`);
        expectEqual(result.stdout, "", `stdout for cursor ${JSON.stringify(cursor)}`);
        expectEqual(memberOf(parseJson(result.stderr), "kind"), "invalid-input", `stderr kind for cursor ${JSON.stringify(cursor)}`);
      }
      expectEqual(requests, 0, "upstream request count for invalid cursors");
    } finally {
      await upstream.close();
    }
  });

  return checks;
}
