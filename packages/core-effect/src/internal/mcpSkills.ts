import { mcpSkills, mergeMcpCapabilities } from "@acid-cat/shared-ts/skills";
import type { McpSkills } from "@acid-cat/shared-ts/skills";
import { isJsonObject } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";
import { Effect } from "effect";

import * as App from "../App.ts";
import { errorMessage, revisionRequestOf } from "./mcpEvents.ts";
import type { RevisionRequest } from "./mcpEvents.ts";

export type { McpSkills } from "@acid-cat/shared-ts/skills";

export function skillsOf<R>(app: App.App<R>, target: string): McpSkills {
  const { targets } = App.document(app);
  const served = mcpSkills(target, Object.hasOwn(targets, target) ? targets[target] : undefined, app.skills);
  if (!served.ok) throw new TypeError(served.error);
  return served.value;
}

const servesSkills = (skills: McpSkills): boolean => Object.keys(skills.capabilities).length > 0;

export interface SkillAnswer {
  readonly request: RevisionRequest;
  readonly message: Effect.Effect<JsonObject>;
}

/** With `server`, each result has its name and version in `_meta`, as the results of the server of `effect/ai` have. */
export function skillAnswerOf(skills: McpSkills, message: unknown, server: { readonly name: string; readonly version: string } | undefined): SkillAnswer | undefined {
  const request = revisionRequestOf(message);
  const answered = request === undefined ? undefined : skills.answer(request.method, request.params);
  if (request === undefined || answered === undefined) return undefined;
  const meta = server === undefined ? {} : { _meta: { "io.modelcontextprotocol/serverInfo": { name: server.name, version: server.version } } };
  return {
    request,
    message: Effect.map(
      Effect.promise(() => answered),
      (answer): JsonObject =>
        "error" in answer
          ? errorMessage(request.id, answer.error)
          : { jsonrpc: "2.0", id: request.id, result: { ...meta, resultType: "complete", ttlMs: 0, cacheScope: "private", ...answer.result } },
    ),
  };
}

/** The server of `effect/ai` declares `resources` only for the resources that it serves itself, so the surface adds the capabilities of the skills to its answer. */
export const discoversSkills = (skills: McpSkills, message: unknown): boolean => servesSkills(skills) && revisionRequestOf(message)?.method === "server/discover";

export function withSkillCapabilities(answer: unknown, skills: McpSkills): unknown {
  const result = isJsonObject(answer) ? answer.result : undefined;
  if (!isJsonObject(answer) || !isJsonObject(result)) return answer;
  const capabilities = isJsonObject(result.capabilities) ? result.capabilities : {};
  return { ...answer, result: { ...result, capabilities: mergeMcpCapabilities(capabilities, skills.capabilities) } };
}

export const discoveredWithSkills = (response: Response, skills: McpSkills): Effect.Effect<Response> =>
  Effect.promise(async () => {
    const text = await response.text();
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      return new Response(text, response);
    }
    const headers = new Headers(response.headers);
    headers.delete("Content-Length");
    return new Response(JSON.stringify(withSkillCapabilities(answer, skills)), { status: response.status, statusText: response.statusText, headers });
  });
