import { readMcpAttachmentResource } from "@acid-cat/shared-ts/mcp-attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { mcpSkills, mergeMcpCapabilities } from "@acid-cat/shared-ts/skills";
import type { McpSkills } from "@acid-cat/shared-ts/skills";
import { isJsonObject, parseAttachmentUri } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";
import { Effect } from "effect";

import * as App from "../App.ts";
import { errorMessage, revisionRequestOf } from "./mcpEvents.ts";
import type { RevisionRequest } from "./mcpEvents.ts";

export type { McpSkills } from "@acid-cat/shared-ts/skills";

export interface McpAttachmentContext {
  readonly store: AttachmentStore;
  readonly owner: string;
  readonly maximumReadBytes?: number | undefined;
}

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
export function skillAnswerOf(
  skills: McpSkills,
  message: unknown,
  server: { readonly name: string; readonly version: string } | undefined,
  attachments?: McpAttachmentContext,
): SkillAnswer | undefined {
  const request = revisionRequestOf(message);
  if (request === undefined) {
    if (attachments === undefined || !isJsonObject(message)) return undefined;
    const id = message.id;
    const method = message.method;
    const params = isJsonObject(message.params) ? message.params : {};
    if ((typeof id !== "string" && typeof id !== "number") || typeof method !== "string") return undefined;
    if (method === "resources/read") {
      const uri = typeof params["uri"] === "string" ? params["uri"] : undefined;
      if (uri !== undefined && parseAttachmentUri(uri) !== undefined) {
        return {
          request: { id, method, params },
          message: Effect.map(
            Effect.promise(() => readMcpAttachmentResource(uri, attachments.store, attachments.owner, attachments.maximumReadBytes)),
            (read): JsonObject =>
              read.ok
                ? { jsonrpc: "2.0", id, result: { contents: [read.content] } }
                : errorMessage(id, { code: read.code, message: read.message, ...(read.data === undefined ? {} : { data: read.data }) }),
          ),
        };
      }
    }
    return undefined;
  }
  const meta = server === undefined ? {} : { _meta: { "io.modelcontextprotocol/serverInfo": { name: server.name, version: server.version } } };
  if (attachments !== undefined && request.method === "resources/read") {
    const uri = typeof request.params["uri"] === "string" ? request.params["uri"] : undefined;
    if (uri !== undefined && parseAttachmentUri(uri) !== undefined) {
      return {
        request,
        message: Effect.map(
          Effect.promise(() => readMcpAttachmentResource(uri, attachments.store, attachments.owner, attachments.maximumReadBytes)),
          (read): JsonObject =>
            read.ok
              ? { jsonrpc: "2.0", id: request.id, result: { ...meta, resultType: "complete", ttlMs: 0, cacheScope: "private", contents: [read.content] } }
              : errorMessage(request.id, { code: read.code, message: read.message, ...(read.data === undefined ? {} : { data: read.data }) }),
        ),
      };
    }
  }
  const answered = skills.answer(request.method, request.params);
  if (answered !== undefined) {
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
  if (attachments !== undefined && request.method === "resources/list") {
    return {
      request,
      message: Effect.succeed({ jsonrpc: "2.0", id: request.id, result: { ...meta, resultType: "complete", ttlMs: 0, cacheScope: "private", resources: [] } }),
    };
  }
  if (attachments !== undefined && request.method === "resources/read") {
    const uri = typeof request.params["uri"] === "string" ? request.params["uri"] : "";
    return {
      request,
      message: Effect.map(
        Effect.promise(() => readMcpAttachmentResource(uri, attachments.store, attachments.owner, attachments.maximumReadBytes)),
        (read): JsonObject =>
          read.ok
            ? { jsonrpc: "2.0", id: request.id, result: { ...meta, resultType: "complete", ttlMs: 0, cacheScope: "private", contents: [read.content] } }
            : errorMessage(request.id, { code: read.code, message: read.message, ...(read.data === undefined ? {} : { data: read.data }) }),
      ),
    };
  }
  return undefined;
}

/** The server of `effect/ai` declares `resources` only for the resources that it serves itself, so the surface adds the capabilities of the skills and attachments to its answer. */
export const discoversSkills = (skills: McpSkills, message: unknown, hasAttachments = false): boolean =>
  (servesSkills(skills) || hasAttachments) && revisionRequestOf(message)?.method === "server/discover";

export function withSkillCapabilities(answer: unknown, skills: McpSkills, hasAttachments = false): unknown {
  const result = isJsonObject(answer) ? answer.result : undefined;
  if (!isJsonObject(answer) || !isJsonObject(result)) return answer;
  const capabilities = isJsonObject(result.capabilities) ? result.capabilities : {};
  return {
    ...answer,
    result: {
      ...result,
      capabilities: mergeMcpCapabilities(capabilities, skills.capabilities, hasAttachments ? { resources: {} } : {}),
    },
  };
}

export const discoveredWithSkills = (response: Response, skills: McpSkills, hasAttachments = false): Effect.Effect<Response> =>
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
    return new Response(JSON.stringify(withSkillCapabilities(answer, skills, hasAttachments)), { status: response.status, statusText: response.statusText, headers });
  });
