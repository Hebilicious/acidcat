import { sessionCatalog, toolCache } from "@acid-cat/shared-ts/catalog";
import type { CorsOptions } from "@acid-cat/shared-ts/remote";
import { mcpOAuth, oauthCard } from "@acid-cat/shared-ts/mcp-oauth";
import type { McpOAuth } from "@acid-cat/shared-ts/mcp-oauth";
export type { McpOAuth } from "@acid-cat/shared-ts/mcp-oauth";
import { DEFAULT_ATTACHMENT_OWNER, memoryAttachmentStore } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { admitted, corsPreflight, jsonResponse, mcpRejection, withCorsHeaders } from "@acid-cat/shared-ts/remote";
import {
  bundle,
  isJsonObject,
  KEEPALIVE_MS,
  MCP_EVENTS_EXTENSION,
  MCP_HEADER_MISMATCH,
  MCP_PROTOCOL_VERSION,
  mcpCapabilityId,
  mcpDiscovered,
  mcpHeaderMismatch,
  mcpServerCard,
  mcpServerCardIdentity,
  mcpServerCardPreflight,
  mcpServerCardResponse,
  mcpServerCardSettings,
  mcpServerUrlOfCardRequest,
  mcpToolAnnotations,
  mcpToolName,
  mcpToolResult,
  mcpWrappedRequest,
  publishesOnServerCard,
  SSE_MEDIA_TYPE,
  sseMessage,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins, JsonObject, McpServerCardIdentity, McpServerCardSettings, Outcome } from "@acid-cat/spec-ts";
import { Cause, Context, Deferred, Effect, Exit, Fiber, FiberMap, Layer, Logger, Option, Queue, Schema, Scope, Semaphore, Sink, Stdio, Stream, SubscriptionRef } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as App from "./App.ts";
import { cancelOnAbort } from "./internal/cancel.ts";
import * as McpEvents from "./internal/mcpEvents.ts";
import { discoveredWithSkills, discoversSkills, skillAnswerOf, skillsOf, withSkillCapabilities } from "./internal/mcpSkills.ts";
import type { McpAttachmentContext, McpSkills, SkillAnswer } from "./internal/mcpSkills.ts";
import { makePolls } from "./internal/poll.ts";
import type { Opener, Polls, PollOptions } from "./internal/poll.ts";
import { refsOf } from "./internal/served.ts";
import { makeWebhooks } from "./internal/webhooks.ts";
import type { WebhookOptions, Webhooks } from "./internal/webhooks.ts";
import { answerWith, closeUnlessStreaming, closeWithServer, decorateResponse, eventStream, keepNothing, servedLike } from "./internal/web.ts";
import type { Keep, Streaming } from "./internal/web.ts";
import type { IncomingRequest, ResponseDecoration } from "./Remote.ts";
import * as Session from "./Session.ts";

export type { PollOptions } from "./internal/poll.ts";
export type { Skill, SkillFiles, SkillFrontmatter, Skills } from "@acid-cat/shared-ts/skills";
export type { AllowedOrigins, McpServerCardSettings as ServerCardSettings, WebhookSigningJwk } from "@acid-cat/spec-ts";
export { WebhookSendError } from "./internal/webhooks.ts";
export type { WebhookOptions, WebhookRequest, WebhookResponse, WebhookSender } from "./internal/webhooks.ts";

/**
 * Wrap the web handler of `toWebHandler` so that it also serves MCP clients of revisions 2025-11-25 and 2025-06-18,
 * which open the session with `initialize` (spec/surfaces/mcp.md#earlier-revisions-through-http). It keeps no state.
 */
export { mcpHandshake as withHandshake } from "@acid-cat/mcp-handshake";
export type { McpHandshakeOptions as HandshakeOptions } from "@acid-cat/mcp-handshake";

export interface AttachmentsOptions {
  /** Pluggable streaming attachment store. Defaults to an in-memory store scoped to this handler. */
  readonly store?: AttachmentStore | undefined;
  /** Maximum bytes allowed for inline `resources/read` of `attachment://<handle>`. Defaults to 16 MiB. */
  readonly maximumReadBytes?: number | undefined;
}

export interface Options<R = never> {
  /** The name and version that the server tells to clients. */
  readonly name: string;
  readonly version: string;
  /**
   * Guidance for a model about the whole server, which `server/discover` gives as `instructions`. The default is the
   * description of the application.
   */
  readonly instructions?: string | undefined;
  /**
   * Serve the tools as text only (spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives a
   * value only as its text content, with no `structuredContent`. The default is `false`.
   */
  readonly textOnly?: boolean | undefined;
  /** The origins that can call the server. A request with no `Origin` header is accepted. The default is no origin. */
  readonly allowedOrigins?: AllowedOrigins | undefined;
  readonly cors?: CorsOptions | undefined;
  /** The target that the server serves. The default is `"mcp"`. */
  readonly target?: string | undefined;
  /** The URL path. The default is `"/mcp"`. */
  readonly path?: `/${string}` | undefined;
  /** The maximum size of a request body, in bytes. The default is 1 MiB. */
  readonly maximumBytes?: number | undefined;
  /**
   * When `toWebHandler` builds the services from `layer`. With `"shared"`, the default, it builds them once, for the
   * first request that passes the screening, and all requests use them. With `"per-request"`, it builds them for each
   * request that passes the screening, and releases them when the response is complete. Use `"per-request"` when a
   * request must not use objects that an earlier request made, for example on Cloudflare Workers, or when a stateful
   * service must not be shared between callers. With `"per-request"`, the layer can read the head of the request from
   * `Remote.IncomingRequest`, and refuse the request with a `Remote.Refusal`.
   */
  readonly services?: "shared" | "per-request" | undefined;
  /**
   * The time in milliseconds with no message on the stream of `events/stream` after which the server sends
   * `notifications/events/heartbeat`. The default is 15 000.
   */
  readonly heartbeatMs?: number | undefined;
  /** The number of occurrences of one subscription that the session keeps for a slow client. See `Session.Options`. */
  readonly eventBuffer?: number | undefined;
  /**
   * The identity of the client of a request: the principal. A poll lease belongs to the principal of the request that
   * started it. Webhook delivery needs a principal. With no function, or with `Option.none()`, the request has no
   * principal. The effect can read the caller from the request layer.
   */
  readonly principal?: ((request: Request) => Effect.Effect<Option.Option<string>, never, R>) | undefined;
  readonly poll?: PollOptions | undefined;
  /**
   * The settings of webhook delivery (spec/surfaces/mcp.md#webhook). Webhook delivery is off when this member is
   * absent. `NodeWebhook.sender` from `@acid-cat/core-effect/node` gives a sender for Node.js.
   */
  readonly webhooks?: WebhookOptions | undefined;
  /**
   * The Server Card at the URL of the server and `/server-card` (spec/surfaces/mcp.md#server-card). The server serves
   * it with the default settings when this member is absent. With `false`, the server serves no card, and a `GET`
   * request to that URL gets 404. A given name, description or URL that breaks the rules makes the server fail when it
   * starts, and so does a version that is a range while the card is on. So do webhook signing keys or egress ranges
   * with the card off.
   */
  readonly oauth?: McpOAuth | undefined;
  readonly serverCard?: McpServerCardSettings | false | undefined;
  /** When this signal aborts, active `events/stream` subscriptions end cleanly as complete (spec/surfaces/README.md#remote-surfaces). */
  readonly closing?: AbortSignal | undefined;
  /** Decorate response headers after execution and before the per-request scope closes. */
  readonly onResponse?: ((response: ResponseDecoration) => Effect.Effect<void, never, R>) | undefined;
  /** Enable MCP attachment handle sharing and `resources/read` for `attachment://<handle>`. */
  readonly attachments?: AttachmentsOptions | undefined;
}

export interface WebHandler {
  (request: Request): Promise<Response>;
  /** End the poll leases and the webhook subscriptions, and release the shared services. */
  readonly dispose: () => Promise<void>;
  readonly [Symbol.asyncDispose]: () => Promise<void>;
}

interface Deliveries {
  readonly polls: Polls | undefined;
  readonly webhooks: Webhooks | undefined;
}

interface Served extends Deliveries {
  readonly skills: McpSkills;
  readonly keep: Keep;
  readonly attachmentStore: AttachmentStore | undefined;
}

const makeDeliveries = (options: Pick<Options, "poll" | "webhooks">): Effect.Effect<Deliveries, never, Scope.Scope> =>
  Effect.gen(function* () {
    const polls = yield* makePolls(options.poll);
    const webhooks = options.webhooks === undefined ? undefined : yield* makeWebhooks(options.webhooks);
    return { polls, webhooks };
  });

/**
 * A web request handler for the MCP server: `(request) => Promise<Response>`. Each request has its own session.
 * `layer` gives the services that the capabilities need. `options.services` tells when the handler builds them.
 *
 * The handler keeps the poll leases and the webhook subscriptions between requests, in the memory of the process.
 * Each one holds a subscription in a session of its own, with the services of the request that started it. With
 * `"per-request"`, these services stay open until the lease or the subscription ends. `dispose` ends them all.
 *
 * With `"per-request"`, the layer can read the head of the request from `Remote.IncomingRequest`, for example to
 * find the caller. When the layer fails with a `Remote.Refusal`, the handler answers with the refusal before it opens
 * a session.
 *
 * The server serves the skills of the target (spec/surfaces/mcp.md#skills) from the `skills` of the application. It
 * throws a `TypeError` when a skill of the target has no files or breaks a rule.
 */
export function toWebHandler<R, E, RO = never>(
  app: App.App<R>,
  layer: Layer.Layer<R | RO, E, IncomingRequest>,
  options: Options<RO> & { readonly services: "per-request" },
): WebHandler;
export function toWebHandler<R, E, RO = never>(app: App.App<R>, layer: Layer.Layer<R | RO, E>, options: Options<RO>): WebHandler;
export function toWebHandler<R, E, RO = never>(app: App.App<R>, layer: Layer.Layer<R | RO, E, IncomingRequest>, options: Options<RO>): WebHandler {
  const identity = cardIdentity(app, options);
  const skills = skillsOf(app, options.target ?? "mcp");
  const attachmentStore = options.attachments === undefined ? undefined : (options.attachments.store ?? memoryAttachmentStore());
  const { answer, dispose: release } = answerWith(layer, options.services);
  const scope = Effect.runSync(Scope.make());
  const deliveries = Effect.runSync(makeDeliveries(options).pipe(Scope.provide(scope)));
  const oauth = mcpOAuth(app, options);
  const handler = async (request: Request): Promise<Response> => {
    const discovery = oauth?.discover(request);
    if (discovery !== undefined) return discovery;
    const card = await Effect.runPromise(answerCard(request, identity, deliveries.webhooks));
    if (card !== undefined) return card;
    const preflight = corsPreflight("mcp", request, options);
    if (preflight !== undefined) return preflight;
    const admitted = await admit(request, options);
    const response =
      admitted instanceof Response
        ? admitted
        : await answer(admitted.request, (requestScope, keep) => respond(app, admitted, options, requestScope, { ...deliveries, skills, keep, attachmentStore }));
    return withCorsHeaders(request, options, oauth?.challenge(request, response) ?? response);
  };
  const dispose = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await release();
  };
  return Object.assign(handler, { dispose, [Symbol.asyncDispose]: dispose });
}

/**
 * Answer one MCP request with a new session. The request is screened and its body is bounded, as in `toWebHandler`.
 * A host that builds the services itself provides them to this Effect. The services must stay open until the stream
 * of `events/stream` ends.
 *
 * This function keeps no state between requests. So it delivers events only with push: `events/poll` and the
 * webhook methods answer `Unsupported`. Use `makeHandle` for a server that also delivers with poll and webhooks.
 * A skill of the target that has no files or breaks a rule is a defect.
 */
export const handle = <R, RO = never>(app: App.App<R>, request: Request, options: Options<RO>) =>
  Effect.flatMap(Effect.sync(() => skillsOf(app, options.target ?? "mcp")), (skills) =>
    Effect.flatMap(answerCard(request, cardIdentity(app, options), undefined), (card) =>
      card !== undefined
        ? Effect.succeed(card)
        : answerAdmitted(app, request, options, { polls: undefined, webhooks: undefined, skills, keep: keepNothing, attachmentStore: options.attachments?.store }),
    ),
  );

/**
 * A function that answers MCP requests, as `handle`, and keeps the poll leases and the webhook subscriptions in the
 * scope. When the scope closes, they end. A host that builds the services itself provides them to each answer. The
 * services of a request must stay open until the stream of `events/stream` ends, and until each lease and webhook
 * subscription that the request started ends. A skill of the target that has no files or breaks a rule is a defect.
 */
export const makeHandle = <R, RO = never>(app: App.App<R>, options: Options<RO>) =>
  Effect.gen(function* () {
    const identity = yield* Effect.sync(() => cardIdentity(app, options));
    const skills = yield* Effect.sync(() => skillsOf(app, options.target ?? "mcp"));
    const deliveries = yield* makeDeliveries(options);
    const attachmentStore = options.attachments === undefined ? undefined : (options.attachments.store ?? memoryAttachmentStore());
    return (request: Request) =>
      Effect.flatMap(answerCard(request, identity, deliveries.webhooks), (card) =>
        card !== undefined ? Effect.succeed(card) : answerAdmitted(app, request, options, { ...deliveries, skills, keep: keepNothing, attachmentStore }),
      );
  });

const answerAdmitted = <R, RO>(app: App.App<R>, request: Request, options: Options<RO>, state: Served) => {
  const oauth = mcpOAuth(app, options);
  const discovery = oauth?.discover(request);
  if (discovery !== undefined) return Effect.succeed(discovery);
  const preflight = corsPreflight("mcp", request, options);
  if (preflight !== undefined) return Effect.succeed(preflight);
  return Effect.flatMap(
    Effect.promise(() => admit(request, options)),
    (admitted) => {
      if (admitted instanceof Response) return Effect.succeed(admitted);
      return Effect.flatMap(Scope.make(), (scope) => respond(app, admitted, options, scope, state));
    },
  ).pipe(Effect.map((response) => withCorsHeaders(request, options, oauth?.challenge(request, response) ?? response)));
};

const cardIdentity = <R, RO>(app: App.App<R>, options: Options<RO>): McpServerCardIdentity | undefined => {
  const settings = mcpServerCardSettings(oauthCard(options.serverCard, options.oauth), publishesOnServerCard(options.webhooks));
  if (settings === undefined) return undefined;
  return mcpServerCardIdentity(settings, { name: options.name, version: options.version, descriptions: [app.description, options.instructions, options.name] });
};

const answerCard = (request: Request, identity: McpServerCardIdentity | undefined, webhooks: Webhooks | undefined): Effect.Effect<Response | undefined> =>
  Effect.gen(function* () {
    const serverUrl = mcpServerUrlOfCardRequest(request);
    if (serverUrl === undefined) return undefined;
    if (identity === undefined) return request.method === "GET" ? new Response(null, { status: 404 }) : undefined;
    const info = webhooks === undefined ? undefined : yield* webhooks.cardInfo;
    return yield* Effect.promise(() => mcpServerCardResponse(request, mcpServerCard(identity, serverUrl, info)));
  });

interface Admitted {
  readonly request: Request;
  readonly message: unknown;
}

async function admit(request: Request, options: Pick<Options, "allowedOrigins" | "maximumBytes">): Promise<Admitted | Response> {
  const body = await admitted("mcp", request, options);
  if (body instanceof Response) return body;
  let message: unknown;
  try {
    message = JSON.parse(body.text);
  } catch {
    return mcpRejection("not-utf8");
  }
  return { request: servedLike(new Request(request.url, { body: body.text, headers: request.headers, method: "POST", signal: request.signal }), request), message };
}

const respond = <R, RO>(app: App.App<R>, admitted: Admitted, options: Options<RO>, scope: Scope.Closeable, state: Served) =>
  Effect.gen(function* () {
    const principal = options.principal === undefined ? Option.none<string>() : yield* options.principal(admitted.request);
    const attachmentOwner = Option.getOrElse(principal, () => DEFAULT_ATTACHMENT_OWNER);
    const attachmentContext: McpAttachmentContext | undefined =
      state.attachmentStore === undefined
        ? undefined
        : { store: state.attachmentStore, owner: attachmentOwner, maximumReadBytes: options.attachments?.maximumReadBytes };
    const skill = skillRequestOf(admitted, state.skills, options, attachmentContext);
    if (skill !== undefined) return yield* answerSkill(admitted.request, skill);
    const sessionOptions: Session.Options = {
      target: options.target ?? "mcp",
      eventBuffer: options.eventBuffer,
      ...(state.attachmentStore === undefined
        ? {}
        : { attachments: state.attachmentStore, attachmentOwner, releaseAttachmentsOnClose: false }),
    };
    const session = yield* Session.make(app, sessionOptions).pipe(Scope.provide(scope));
    const hasEvents = session.catalog.events !== undefined;
    const request = admitted.request;
    const events = hasEvents ? eventsRequestOf(admitted) : undefined;
    if (events !== undefined) return yield* answerEvents(app, session, events, request, options, scope, state, principal, sessionOptions);
    const origin = request.headers.get("Origin");
    const server = McpServer.layerHttp({
      name: options.name,
      version: options.version,
      instructions: options.instructions ?? app.description,
      path: options.path ?? "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      allowedOrigins: origin === null ? [] : [origin],
      ...(hasEvents ? { extensions: McpEvents.EXTENSIONS } : {}),
    });
    const { message } = admitted;
    const name = isJsonObject(message) && message.method === "tools/call" && isJsonObject(message.params) ? message.params.name : undefined;
    const capabilityId = typeof name === "string" ? mcpCapabilityId(session.catalog.capabilities, name) : undefined;
    const ids = capabilityId === undefined ? undefined : [capabilityId];
    const routes = Layer.effectDiscard(register(session, ids, request.signal, options.textOnly === true)).pipe(Layer.provideMerge(server));
    const answer = yield* HttpRouter.toHttpEffect(routes).pipe(Scope.provide(scope));
    // `toHandled` applies the pre-response handlers of `effect/ai`, which set the status 400 of a HeaderMismatch.
    let sent: HttpServerResponse.HttpServerResponse | undefined;
    yield* HttpEffect.toHandled(answer, (_, response) => Effect.sync(() => void (sent = response))).pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
      Scope.provide(scope),
    );
    if (sent === undefined) return new Response(null, { status: 500 });
    const response = HttpServerResponse.toWeb(sent);
    const hasAttachments = attachmentContext !== undefined;
    return discoversSkills(state.skills, admitted.message, hasAttachments) ? yield* discoveredWithSkills(response, state.skills, hasAttachments) : response;
  }).pipe(Effect.flatMap(decorateResponse(options.onResponse, admitted.request)), closeUnlessStreaming(scope));

const answerSkill = (http: Request, skill: SkillAnswer): Effect.Effect<Response> => {
  const refused = refusedHeaders(http, skill.request, undefined);
  return refused === undefined ? Effect.map(skill.message, (message) => jsonResponse(200, message)) : Effect.succeed(refused);
};

function refusedHeaders(http: Request, request: McpEvents.RevisionRequest, inputSchema: JsonObject | undefined): Response | undefined {
  const accepted = (http.headers.get("Accept") ?? "").split(",").map((each) => each.split(";")[0]?.trim().toLowerCase());
  if (!accepted.includes("application/json") || !accepted.includes(SSE_MEDIA_TYPE)) return new Response(null, { status: 406 });
  const mismatch = mcpHeaderMismatch((name) => http.headers.get(name), request.method, request.params, inputSchema);
  return mismatch === undefined ? undefined : jsonResponse(400, McpEvents.errorMessage(request.id, { code: MCP_HEADER_MISMATCH, message: mismatch }));
}

const ofRevision = (admitted: Admitted): boolean => admitted.request.headers.get("MCP-Protocol-Version") === MCP_PROTOCOL_VERSION;

const eventsRequestOf = (admitted: Admitted): McpEvents.RevisionRequest | undefined => (ofRevision(admitted) ? McpEvents.eventsRequestOf(admitted.message) : undefined);

const skillRequestOf = (
  admitted: Admitted,
  skills: McpSkills,
  server: Pick<Options, "name" | "version"> | undefined,
  attachments?: McpAttachmentContext,
): SkillAnswer | undefined => (ofRevision(admitted) ? skillAnswerOf(skills, admitted.message, server, attachments) : undefined);

const answerEvents = <R, RO>(
  app: App.App<R>,
  session: Session.Session<R>,
  events: McpEvents.RevisionRequest,
  request: Request,
  options: EventsOptions<RO>,
  scope: Scope.Closeable,
  state: Deliveries & { readonly keep: Keep },
  principal: Option.Option<string>,
  sessionOptions: Session.Options,
) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<R>();
    const open: Opener<R> = (holder) => Effect.andThen(state.keep(holder), Session.make(app, sessionOptions).pipe(Scope.provide(holder), Effect.provideContext(context)));
    const answerOptions: McpEvents.AnswerOptions<R> = {
      defaultHeartbeatMs: options.heartbeatMs ?? KEEPALIVE_MS,
      principal,
      polls: state.polls,
      webhooks: state.webhooks,
      open,
    };
    return yield* respondToEvents(session, events, request, answerOptions, scope, options.closing);
  });

export type EventsOptions<R = never> = Pick<
  Options<R>,
  "allowedOrigins" | "cors" | "target" | "maximumBytes" | "services" | "heartbeatMs" | "eventBuffer" | "principal" | "poll" | "webhooks" | "oauth" | "serverCard" | "closing" | "onResponse"
>;

/**
 * The `extensions` of the capabilities of a server that serves the events extension. Give them to the server of
 * `effect/ai` that `withEvents` wraps: `McpServer.layerHttp({ …, extensions: Mcp.eventsExtensions })`.
 */
export const eventsExtensions: { readonly [name: string]: JsonObject } = McpEvents.EXTENSIONS;

/**
 * Serve the events of an application beside an MCP server of your own, through HTTP (spec/surfaces/mcp.md#events).
 * `server` is the web handler of your server, for example a server of `effect/ai` with your own tools. The result is a
 * web handler for the same URL. It screens each request as `toWebHandler` does. It answers each request of the events
 * extension of revision 2026-07-28 itself, with push, poll and, if `options.webhooks` turns it on, webhook delivery,
 * for the events in the catalog of the target `options.target`. It gives each other request to `server`.
 *
 * Your server declares the extension: give it `eventsExtensions` as the `extensions` of its capabilities, so that
 * `server/discover` tells clients that the server serves events. `dispose` ends the poll leases and the webhook
 * subscriptions, and releases the shared services. It does not dispose `server`. With `"per-request"`, the layer can
 * read `Remote.IncomingRequest` and refuse a request of the events extension or of the skills with a
 * `Remote.Refusal`, as in `toWebHandler`.
 *
 * The result serves a Server Card for `server`, unless `options.serverCard` is `false`. For each request of the card, it
 * sends `server/discover` of revision 2026-07-28 to `server`, and takes from its answer the version, the revisions,
 * the name of the server for the default name, and the `instructions` for the default description, before the
 * description of the application. If `server` does not answer `server/discover` with a result from which a card can
 * come, the request of the card gets 502.
 *
 * The result also serves the skills of the target `options.target` (spec/surfaces/mcp.md#skills) from the `skills` of
 * the application. It answers `skills/list`, `skills/get`, `resources/list` and `resources/read` of revision 2026-07-28
 * itself, and adds the capabilities of the skills to the answer of `server` to `server/discover`. It throws a
 * `TypeError` when a skill of the target has no files or breaks a rule.
 */
export function withEvents<R, E, RO = never>(
  app: App.App<R>,
  layer: Layer.Layer<R | RO, E, IncomingRequest>,
  server: (request: Request) => Promise<Response>,
  options: EventsOptions<RO> & { readonly services: "per-request" },
): WebHandler;
export function withEvents<R, E, RO = never>(
  app: App.App<R>,
  layer: Layer.Layer<R | RO, E>,
  server: (request: Request) => Promise<Response>,
  options: EventsOptions<RO>,
): WebHandler;
export function withEvents<R, E, RO = never>(
  app: App.App<R>,
  layer: Layer.Layer<R | RO, E, IncomingRequest>,
  server: (request: Request) => Promise<Response>,
  options: EventsOptions<RO>,
): WebHandler {
  const cardSettings = mcpServerCardSettings(oauthCard(options.serverCard, options.oauth), publishesOnServerCard(options.webhooks));
  const target = options.target ?? "mcp";
  const hasEvents = sessionCatalog(App.document(app), target).events !== undefined;
  const skills = skillsOf(app, target);
  const { answer, dispose: release } = answerWith(layer, options.services);
  const scope = Effect.runSync(Scope.make());
  const deliveries = Effect.runSync(makeDeliveries(options).pipe(Scope.provide(scope)));
  const handleEventsRequest = async (request: Request): Promise<Response> => {
    const admitted = await admit(request, options);
    if (admitted instanceof Response) return admitted;
    const skill = skillRequestOf(admitted, skills, undefined);
    if (skill !== undefined) {
      return answer(admitted.request, (requestScope) =>
        answerSkill(admitted.request, skill).pipe(Effect.flatMap(decorateResponse(options.onResponse, admitted.request)), closeUnlessStreaming(requestScope)),
      );
    }
    const events = hasEvents ? eventsRequestOf(admitted) : undefined;
    if (events === undefined) {
      const response = await server(admitted.request);
      return discoversSkills(skills, admitted.message) ? Effect.runPromise(discoveredWithSkills(response, skills)) : response;
    }
    return answer(admitted.request, (requestScope, keep) =>
      Effect.gen(function* () {
        const principal = options.principal === undefined ? Option.none<string>() : yield* options.principal(admitted.request);
        const sessionOptions = { target, eventBuffer: options.eventBuffer };
        const session = yield* Session.make(app, sessionOptions).pipe(Scope.provide(requestScope));
        return yield* answerEvents(app, session, events, admitted.request, options, requestScope, { ...deliveries, keep }, principal, sessionOptions);
      }).pipe(Effect.flatMap(decorateResponse(options.onResponse, admitted.request)), closeUnlessStreaming(requestScope)),
    );
  };
  const oauth = mcpOAuth(app, options);
  const handler = async (request: Request): Promise<Response> => {
    const discovery = oauth?.discover(request);
    if (discovery !== undefined) return discovery;
    const serverUrl = mcpServerUrlOfCardRequest(request);
    if (serverUrl !== undefined && cardSettings !== undefined) return cardOfServer(app, server, request, serverUrl, cardSettings, deliveries.webhooks);
    if (serverUrl !== undefined && request.method === "GET") return new Response(null, { status: 404 });
    const preflight = corsPreflight("mcp", request, options);
    if (preflight !== undefined) return preflight;
    const response = await handleEventsRequest(request);
    return withCorsHeaders(request, options, oauth?.challenge(request, response) ?? response);
  };
  const dispose = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await release();
  };
  return Object.assign(handler, { dispose, [Symbol.asyncDispose]: dispose });
}

async function cardOfServer<R>(
  app: App.App<R>,
  server: (request: Request) => Promise<Response>,
  request: Request,
  serverUrl: string,
  settings: McpServerCardSettings,
  webhooks: Webhooks | undefined,
): Promise<Response> {
  const preflight = mcpServerCardPreflight(request);
  if (preflight !== undefined) return preflight;
  const discovered = await discover(server, serverUrl, request.signal);
  if (discovered === undefined) return new Response(null, { status: 502 });
  let identity: McpServerCardIdentity;
  try {
    identity = mcpServerCardIdentity(settings, { name: discovered.name, version: discovered.version, descriptions: [discovered.instructions, app.description, discovered.name] });
  } catch {
    return new Response(null, { status: 502 });
  }
  const info = webhooks === undefined ? undefined : await Effect.runPromise(webhooks.cardInfo);
  return mcpServerCardResponse(request, mcpServerCard(identity, serverUrl, info, discovered.supportedVersions));
}

interface Discovered {
  readonly name: string;
  readonly version: string;
  readonly instructions: string | undefined;
  readonly supportedVersions: readonly string[];
}

async function discover(server: (request: Request) => Promise<Response>, url: string, signal: AbortSignal): Promise<Discovered | undefined> {
  let message: unknown;
  try {
    const { headers, body } = mcpWrappedRequest("server/discover");
    const response = await server(new Request(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body, signal }));
    if (!response.ok) return undefined;
    message = JSON.parse(await response.text());
  } catch {
    return undefined;
  }
  const result = isJsonObject(message) ? message["result"] : undefined;
  if (!isJsonObject(result)) return undefined;
  const { name, version, instructions, supportedVersions } = mcpDiscovered(result);
  if (name === undefined || version === undefined) return undefined;
  return { name, version, instructions, supportedVersions: supportedVersions ?? [MCP_PROTOCOL_VERSION] };
}

const respondToEvents = <R>(
  session: Session.Session<R>,
  request: McpEvents.RevisionRequest,
  http: Request,
  options: McpEvents.AnswerOptions<R>,
  scope: Scope.Closeable,
  closing?: AbortSignal,
): Effect.Effect<Response | Streaming> =>
  Effect.gen(function* () {
    const refused = refusedHeaders(http, request, McpEvents.inputSchemaOf(session.catalog, request.params.name));
    if (refused !== undefined) return refused;
    if (request.method === "events/stream") yield* closeWithServer(http, scope, closing);
    const answer = yield* McpEvents.answer(session, request, options).pipe(Scope.provide(scope));
    if (answer._tag === "Message") return jsonResponse(200, answer.message);
    const body = answer.messages.pipe(
      Stream.map((each) => sseMessage({ data: JSON.stringify(each) })),
      Stream.encodeText,
      Stream.ensuring(Scope.close(scope, Exit.void)),
      Stream.toReadableStreamWith(yield* Effect.context<never>(), { signal: http.signal }),
    );
    return eventStream(body, http, scope);
  });

/**
 * Register one tool for each available capability in the catalog of the session. The abort of `signal` cancels the calls
 * of the tools. With `textOnly`, the tools are text only, as with the option `textOnly`.
 */
export const registerTools = (session: Session.Session, signal: AbortSignal = new AbortController().signal, textOnly = false) =>
  register(session, undefined, signal, textOnly);

const register = (session: Session.Session, ids: readonly string[] | undefined, signal: AbortSignal, textOnly: boolean) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    for (const id of ids ?? Object.keys(session.catalog.capabilities)) {
      if (!(yield* session.availability(id)).available) continue;
      yield* server.addTool(yield* toolFor(session, id, textOnly, Context.empty(), cancelOnAbort(signal)));
    }
  });

const descriptors = toolCache<McpSchema.Tool>();

const describeTool = (session: Session.Session, id: string, textOnly: boolean) =>
  Effect.gen(function* () {
    const tools = descriptors(session.catalog, textOnly);
    const existing = tools.get(id);
    if (existing !== undefined) return existing;
    const capability = session.catalog.capabilities[id];
    if (capability === undefined) return yield* Effect.die(new Error(`The catalog of the session has no capability ${id}.`));
    const types = session.catalog.$defs ?? {};
    const output = capability.output === undefined ? undefined : bundle(capability.output, types);
    const hasOutputSchema = !textOnly && output?.type === "object";
    const inputSchema = yield* decodeToolInput(bundle(capability.input ?? { type: "object" }, types));
    const outputSchema = hasOutputSchema ? yield* decodeToolOutput(output) : undefined;
    const tool = new McpSchema.Tool({
      name: mcpToolName(id),
      description: capability.description,
      inputSchema,
      ...(outputSchema === undefined ? {} : { outputSchema }),
      annotations: mcpToolAnnotations(capability),
    });
    tools.set(id, tool);
    return tool;
  });

const toolFor = (
  session: Session.Session,
  id: string,
  textOnly: boolean,
  annotations: Context.Context<never>,
  around: (call: Effect.Effect<Outcome<unknown, unknown>>) => Effect.Effect<Outcome<unknown, unknown>> = (call) => call,
) =>
  Effect.gen(function* () {
    const tool = yield* describeTool(session, id, textOnly);
    const hasOutputSchema = tool.outputSchema !== undefined;
    return {
      tool,
      annotations,
      handle: (payload: unknown) =>
        around(session.invoke(id, payload ?? {})).pipe(Effect.flatMap((outcome) => decodeToolResult(mcpToolResult(outcome, hasOutputSchema)))),
    };
  });

export interface StdioOptions {
  /** The name and version that the server tells to clients. */
  readonly name: string;
  readonly version: string;
  /** Guidance for a model about the whole server. The default is the description of the application. */
  readonly instructions?: string | undefined;
  /**
   * Serve the tools as text only (spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives a
   * value only as its text content, with no `structuredContent`. The default is `false`.
   */
  readonly textOnly?: boolean | undefined;
  /** The target that the server serves. The default is `"mcp"`. */
  readonly target?: string | undefined;
  /**
   * The time in milliseconds with no message for a subscription after which the server sends
   * `notifications/events/heartbeat`. The default is 15 000.
   */
  readonly heartbeatMs?: number | undefined;
  /** The number of occurrences of one subscription that the session keeps for a slow client. See `Session.Options`. */
  readonly eventBuffer?: number | undefined;
  /** The settings of poll delivery (spec/surfaces/mcp.md#poll). The process has no principal. */
  readonly poll?: PollOptions | undefined;
  /** Enable MCP attachment `resources/read` for `attachment://<handle>` and custom attachment store. */
  readonly attachments?: AttachmentsOptions | undefined;
}

type Inbound = { readonly _tag: "Request"; readonly request: McpEvents.RevisionRequest } | { readonly _tag: "Cancel"; readonly id: McpEvents.RequestId };

interface EventsInput {
  readonly inbox: Queue.Queue<Inbound>;
  readonly initializes: Set<McpEvents.RequestId>;
}

/**
 * The MCP server through the standard input and output of `Stdio` (spec/surfaces/mcp.md#stdio), while the scope of the
 * layer is open. The server is one session. It serves revision 2026-07-28, and the `initialize` handshake of revisions
 * 2025-11-25 and 2025-06-18. The logs of the effects in the layer go to standard error.
 *
 * When the target has events, the server also serves the events extension to clients of revision 2026-07-28. When the
 * target has skills, the server serves them from the `skills` of the application to clients of revision 2026-07-28
 * (spec/surfaces/mcp.md#skills). The server of `effect/ai` has no way to add methods, so the surface takes the requests
 * of the extensions from standard input before the server reads it, and writes their messages to standard output
 * itself. A skill of the target that has no files or breaks a rule is a defect.
 */
export const layerStdio = <R>(app: App.App<R>, options: StdioOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const target = options.target ?? "mcp";
      const hasEvents = sessionCatalog(App.document(app), target).events !== undefined;
      const skills = yield* Effect.sync(() => skillsOf(app, target));
      const attachmentStore = options.attachments === undefined ? undefined : (options.attachments.store ?? memoryAttachmentStore());
      const attachmentOwner = globalThis.crypto.randomUUID();
      const attachmentContext: McpAttachmentContext | undefined =
        attachmentStore === undefined ? undefined : { store: attachmentStore, owner: attachmentOwner, maximumReadBytes: options.attachments?.maximumReadBytes };
      const events: EventsInput | undefined = hasEvents ? { inbox: yield* Queue.unbounded<Inbound>(), initializes: new Set() } : undefined;
      return Layer.effectDiscard(
        Effect.gen(function* () {
          const sessionOptions: Session.Options = {
            target,
            eventBuffer: options.eventBuffer,
            ...(attachmentStore === undefined ? {} : { attachments: attachmentStore, attachmentOwner }),
          };
          const session = yield* Session.make(app, sessionOptions);
          yield* serveTools(session, options.textOnly === true);
          if (events === undefined) return;
          const context = yield* Effect.context<R>();
          const pollSessionOptions: Session.Options = {
            target,
            eventBuffer: options.eventBuffer,
            ...(attachmentStore === undefined ? {} : { attachments: attachmentStore, attachmentOwner, releaseAttachmentsOnClose: false }),
          };
          const answerOptions: McpEvents.AnswerOptions<R> = {
            defaultHeartbeatMs: options.heartbeatMs ?? KEEPALIVE_MS,
            principal: Option.none(),
            polls: yield* makePolls(options.poll),
            webhooks: undefined,
            open: (holder) => Session.make(app, pollSessionOptions).pipe(Scope.provide(holder), Effect.provideContext(context)),
          };
          yield* serveEvents(session, events.inbox, answerOptions);
        }),
      ).pipe(
        Layer.provideMerge(
          McpServer.layerStdio({
            name: options.name,
            version: options.version,
            instructions: options.instructions ?? app.description,
            protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
            ...(hasEvents ? { extensions: McpEvents.EXTENSIONS } : {}),
          }),
        ),
        Layer.provide(Layer.effect(Stdio.Stdio, Effect.map(Effect.service(Stdio.Stdio), (stdio) => framed(stdio, events, skills, options, attachmentContext)))),
        // Standard output carries only MCP messages, so the logs go to standard error.
        Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
      );
    }),
  );

const framed = (
  stdio: Stdio.Stdio,
  events: EventsInput | undefined,
  skills: McpSkills,
  server: Pick<StdioOptions, "name" | "version">,
  attachments?: McpAttachmentContext,
): Stdio.Stdio => {
  const write = (line: string) => Effect.ignore(Stream.run(Stream.make(line), stdio.stdout()));
  const parseError = `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The line is not JSON." } })}\n`;
  const discovers = new Set<McpEvents.RequestId>();
  const hasAttachments = attachments !== undefined;
  const parse = (line: string): { readonly json: unknown } | undefined => {
    try {
      return { json: JSON.parse(line) };
    } catch {
      return undefined;
    }
  };
  const route = (message: unknown): Effect.Effect<boolean> => {
    const skill = skillAnswerOf(skills, message, server, attachments);
    if (skill !== undefined) return Effect.as(Effect.flatMap(skill.message, (answer) => write(`${JSON.stringify(answer)}\n`)), false);
    const discover = discoversSkills(skills, message, hasAttachments) ? McpEvents.revisionRequestOf(message) : undefined;
    if (discover !== undefined) discovers.add(discover.id);
    if (events === undefined || !isJsonObject(message)) return Effect.succeed(true);
    const request = McpEvents.eventsRequestOf(message);
    if (request !== undefined) return Effect.as(Queue.offer(events.inbox, { _tag: "Request", request }), false);
    const params = message.params;
    const cancelled = message.method === "notifications/cancelled" && isJsonObject(params) ? params.requestId : undefined;
    if (typeof cancelled === "string" || typeof cancelled === "number") return Effect.as(Queue.offer(events.inbox, { _tag: "Cancel", id: cancelled }), true);
    if (message.method === "initialize" && (typeof message.id === "string" || typeof message.id === "number")) events.initializes.add(message.id);
    return Effect.succeed(true);
  };
  const stdin = stdio.stdin.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filter((line) => line.trim() !== ""),
    Stream.filterEffect((line) => {
      const parsed = parse(line);
      return parsed === undefined ? Effect.as(write(parseError), false) : route(parsed.json);
    }),
    Stream.map((line) => `${line}\n`),
    Stream.encodeText,
  );
  const initializes = events?.initializes ?? new Set<McpEvents.RequestId>();
  const stdout: Stdio.Stdio["stdout"] = (options) =>
    stdio.stdout(options).pipe(Sink.mapInput((chunk: string | Uint8Array) => (typeof chunk === "string" ? withSkillsDiscovered(withoutEventsExtension(chunk, initializes), discovers, skills, hasAttachments) : chunk)));
  return Stdio.make({ ...stdio, stdin, stdout });
};

function withSkillsDiscovered(chunk: string, discovers: Set<McpEvents.RequestId>, skills: McpSkills, hasAttachments: boolean): string {
  if (discovers.size === 0) return chunk;
  let message: unknown;
  try {
    message = JSON.parse(chunk);
  } catch {
    return chunk;
  }
  if (!isJsonObject(message) || (typeof message.id !== "string" && typeof message.id !== "number") || !discovers.has(message.id)) return chunk;
  discovers.delete(message.id);
  return `${JSON.stringify(withSkillCapabilities(message, skills, hasAttachments))}\n`;
}

/**
 * The result of `initialize` gets no `extensions` member for events (spec/surfaces/mcp.md#events): the server of
 * `effect/ai` declares the extension for all revisions.
 */
function withoutEventsExtension(chunk: string, initializes: Set<McpEvents.RequestId>): string {
  if (initializes.size === 0) return chunk;
  let message: unknown;
  try {
    message = JSON.parse(chunk);
  } catch {
    return chunk;
  }
  if (!isJsonObject(message) || (typeof message.id !== "string" && typeof message.id !== "number") || !initializes.has(message.id)) return chunk;
  initializes.delete(message.id);
  const result = message.result;
  const capabilities = isJsonObject(result) ? result.capabilities : undefined;
  const extensions = isJsonObject(capabilities) ? capabilities.extensions : undefined;
  if (!isJsonObject(result) || !isJsonObject(capabilities) || !isJsonObject(extensions) || !(MCP_EVENTS_EXTENSION in extensions)) return chunk;
  const { [MCP_EVENTS_EXTENSION]: _, ...others } = extensions;
  const { extensions: __, ...rest } = capabilities;
  const kept = Object.keys(others).length === 0 ? rest : { ...rest, extensions: others };
  return `${JSON.stringify({ ...message, result: { ...result, capabilities: kept } })}\n`;
}

const serveEvents = <R>(session: Session.Session<R>, inbox: Queue.Queue<Inbound>, answerOptions: McpEvents.AnswerOptions<R>) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const lock = yield* Semaphore.make(1);
    const write = (message: JsonObject) => lock.withPermit(Effect.ignore(Stream.run(Stream.make(`${JSON.stringify(message)}\n`), stdio.stdout())));
    const subscriptions = yield* FiberMap.make<string>();
    const keyOf = (id: McpEvents.RequestId) => `${typeof id}:${id}`;
    yield* Queue.take(inbox).pipe(
      Effect.flatMap((inbound) => {
        if (inbound._tag === "Cancel") return FiberMap.remove(subscriptions, keyOf(inbound.id));
        const answered = McpEvents.answer(session, inbound.request, answerOptions).pipe(
          Effect.flatMap((answer) => (answer._tag === "Message" ? write(answer.message) : Stream.runForEach(answer.messages, write))),
          Effect.scoped,
        );
        return Effect.asVoid(FiberMap.run(subscriptions, keyOf(inbound.request.id), answered));
      }),
      Effect.forever,
      Effect.forkScoped({ startImmediately: true }),
    );
  });

/**
 * Serve the MCP server through the standard input and output of `Stdio` until standard input ends, or until
 * `Session.cancelled` ends in the `run` of a capability with `finishAfterCancel: true`. Then the session closes: the
 * calls in progress are cancelled, and the effect completes. The process is one session.
 */
export const serveStdio = <R>(app: App.App<R>, options: StdioOptions) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const ended = yield* Deferred.make<void>();
    const input = Stdio.make({ ...stdio, stdin: stdio.stdin.pipe(Stream.ensuring(Deferred.done(ended, Exit.void))) });
    const server = layerStdio(app, options).pipe(Layer.provide(Layer.succeed(Stdio.Stdio, input)));
    // The server of `effect/ai` interrupts its own fiber when it stops writing standard output. That is a normal end too.
    const fiber = yield* Effect.forkChild(Layer.launch(server), { startImmediately: true });
    yield* Effect.raceAllFirst([Effect.asVoid(Fiber.await(fiber)), Deferred.await(ended), Session.cancelled]);
    yield* Fiber.interrupt(fiber);
    const exit = yield* Fiber.await(fiber);
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.failCause(exit.cause);
  });

const serveTools = (session: Session.Session, textOnly: boolean) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const refs = refsOf(session);
    const ids = Object.keys(session.catalog.capabilities).filter((id) => refs.denied(id) === undefined);
    const isAvailable = (id: string) => {
      const ref = refs.availability(id);
      return ref === undefined || SubscriptionRef.getUnsafe(ref).available;
    };
    const seen = new Map(ids.map((id) => [id, isAvailable(id)]));
    const seenIds = () => ids.filter((id) => seen.get(id) === true).join("\n");
    let listed = seenIds();
    const followed = ids.flatMap((id) => {
      const ref = refs.availability(id);
      return ref === undefined ? [] : [SubscriptionRef.changes(ref).pipe(Stream.map((availability) => ({ id, available: availability.available })))];
    });
    yield* Stream.mergeAll(followed, { concurrency: "unbounded" }).pipe(
      Stream.runForEach(({ id, available }) =>
        Effect.suspend(() => {
          seen.set(id, available);
          const next = seenIds();
          if (next === listed) return Effect.void;
          listed = next;
          return server.notifications["notifications/tools/list_changed"]({});
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    for (const id of ids) yield* server.addTool(yield* toolFor(session, id, textOnly, Context.make(McpSchema.EnabledWhen, () => isAvailable(id))));
  });

const decodeToolInput = (schema: JsonObject) => Effect.orDie(Schema.decodeUnknownEffect(McpSchema.ToolJson)(schema));
const decodeToolOutput = (schema: unknown) => Effect.orDie(Schema.decodeUnknownEffect(McpSchema.ToolOutputJson)(schema));
const decodeToolResult = (result: unknown) => Effect.orDie(Schema.decodeUnknownEffect(McpSchema.CallToolResult)(result));

