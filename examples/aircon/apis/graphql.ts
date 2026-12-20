import SchemaBuilder from "@pothos/core";
import { CallFailureError } from "@acid-cat/core-ts";
import type { FailureOf, Session } from "@acid-cat/core-ts";
import { GraphQLError } from "graphql";
import { useServer } from "graphql-ws/use/ws";
import { createYoga } from "graphql-yoga";
import type { WebSocketServer } from "ws";

import { diagnosticsAttach, diagnosticsCapture, fanSet, modeSet, powerSet, readingsList, statusChanged, statusGet, temperatureSet } from "../core-ts/aircon.ts";
import type { Context as AirconContext } from "../core-ts/aircon.ts";
import { $defs } from "../core-ts/acidcatgen/catalog.ts";
import type { AirconDiagnosticsAttachOutput, AirconDiagnosticsCaptureOutput, AirconReadingsListInput, AirconReadingsListOutput, FailureAttachmentUnavailable, FailureOffline, FailurePoweredOff, Reading, Status } from "../core-ts/acidcatgen/catalog.ts";
import { forbidden, foreignOrigin, httpSurface, openSession } from "./shared.ts";
import type { ApiOptions } from "./shared.ts";

interface Context {
  readonly session: Session<AirconContext>;
}

type Offline = FailureOf<{ Offline: FailureOffline }>;
type PoweredOff = Pick<FailureOf<{ PoweredOff: FailurePoweredOff }>, "_tag">;
type AttachmentUnavailable = Pick<FailureOf<{ AttachmentUnavailable: FailureAttachmentUnavailable }>, "_tag">;

const builder = new SchemaBuilder<{ Context: Context; DefaultFieldNullability: false }>({ defaultFieldNullability: false });

const ModeType = builder.enumType("Mode", { values: $defs.Mode.enum });
const FanSpeedType = builder.enumType("FanSpeed", { values: $defs.FanSpeed.enum });
const AlertType = builder.enumType("Alert", { values: $defs.Alert.enum });

const StatusType = builder.objectRef<Status>("Status").implement({
  description: "The power, mode, fan speed, target temperature and room temperature of the unit.",
  fields: (t) => ({
    power: t.exposeBoolean("power"),
    mode: t.field({ type: ModeType, resolve: (unit) => unit.mode }),
    fan: t.field({ type: FanSpeedType, resolve: (unit) => unit.fan }),
    targetCelsius: t.exposeFloat("targetCelsius"),
    roomCelsius: t.exposeFloat("roomCelsius"),
  }),
});

const FilterOpType = builder.enumType("FilterOp", {
  description: "ONE_OF keeps the readings whose field is or contains one of the values. NONE_OF keeps the readings whose field is or contains none of the values.",
  values: { ONE_OF: { value: "=" }, NONE_OF: { value: "!=" } } as const,
});

const AlertFilterType = builder.inputType("AlertFilter", {
  fields: (t) => ({ op: t.field({ type: FilterOpType, required: true }), values: t.field({ type: [AlertType], required: true }) }),
});

const StringFilterType = builder.inputType("StringFilter", {
  fields: (t) => ({ op: t.field({ type: FilterOpType, required: true }), values: t.stringList({ required: true }) }),
});

const NullableStringFilterType = builder.inputType("NullableStringFilter", {
  fields: (t) => ({ op: t.field({ type: FilterOpType, required: true }), values: t.stringList({ required: { list: true, items: false } }) }),
});

const FloatFilterType = builder.inputType("FloatFilter", {
  fields: (t) => ({ op: t.field({ type: FilterOpType, required: true }), values: t.floatList({ required: true }) }),
});

const ModeFilterType = builder.inputType("ModeFilter", {
  fields: (t) => ({ op: t.field({ type: FilterOpType, required: true }), values: t.field({ type: [ModeType], required: true }) }),
});

const FanSpeedFilterType = builder.inputType("FanSpeedFilter", {
  fields: (t) => ({ op: t.field({ type: FilterOpType, required: true }), values: t.field({ type: [FanSpeedType], required: true }) }),
});

const ReadingFilterType = builder.inputType("ReadingFilter", {
  description: "A filter on one field of a reading.",
  isOneOf: true,
  fields: (t) => ({
    alerts: t.field({ type: AlertFilterType }),
    at: t.field({ type: StringFilterType }),
    celsius: t.field({ type: FloatFilterType }),
    fan: t.field({ type: FanSpeedFilterType }),
    mode: t.field({ type: ModeFilterType }),
    note: t.field({ type: NullableStringFilterType }),
  }),
});

type ReadingFilter = typeof ReadingFilterType.$inferInput;

function filterOf(filter: ReadingFilter): NonNullable<AirconReadingsListInput["where"]>[number] {
  if (filter.alerts) return { field: "alerts", ...filter.alerts };
  if (filter.at) return { field: "at", ...filter.at };
  if (filter.celsius) return { field: "celsius", ...filter.celsius };
  if (filter.fan) return { field: "fan", ...filter.fan };
  if (filter.mode) return { field: "mode", ...filter.mode };
  if (filter.note) return { field: "note", op: filter.note.op, values: filter.note.values.map((value) => value ?? null) };
  throw new GraphQLError("A filter must have one field.");
}

const ReadingType = builder.objectRef<Reading>("Reading").implement({
  description: "The room temperature, the mode, the fan speed and the alerts of the unit at one time.",
  fields: (t) => ({
    at: t.exposeString("at"),
    celsius: t.exposeFloat("celsius"),
    mode: t.field({ type: ModeType, resolve: (reading) => reading.mode }),
    fan: t.field({ type: FanSpeedType, resolve: (reading) => reading.fan }),
    alerts: t.field({ type: [AlertType], resolve: (reading) => [...reading.alerts] }),
    note: t.exposeString("note", { nullable: true }),
  }),
});

const ReadingsType = builder.objectRef<AirconReadingsListOutput>("Readings").implement({
  description: "One page of readings, and the cursor of the next page.",
  fields: (t) => ({
    items: t.field({ type: [ReadingType], resolve: (page) => page.items }),
    nextCursor: t.exposeString("nextCursor", { nullable: true }),
  }),
});

const OfflineType = builder.objectRef<Offline>("Offline").implement({
  description: "The unit is not on the network.",
  fields: (t) => ({
    _tag: t.exposeString("_tag"),
    since: t.exposeString("since", { nullable: true }),
  }),
});

const PoweredOffType = builder.objectRef<PoweredOff>("PoweredOff").implement({
  description: "The unit is off, so it cannot change its mode.",
  fields: (t) => ({ _tag: t.exposeString("_tag") }),
});

const AttachmentUnavailableType = builder.objectRef<AttachmentUnavailable>("AttachmentUnavailable").implement({
  description: "The attachment handle is unknown, released, or not owned by the caller.",
  fields: (t) => ({ _tag: t.exposeString("_tag") }),
});

const DiagnosticBundleType = builder.objectRef<AirconDiagnosticsAttachOutput>("DiagnosticBundle").implement({
  description: "Metadata of an attached diagnostic bundle.",
  fields: (t) => ({
    name: t.exposeString("name"),
    mediaType: t.exposeString("mediaType"),
    size: t.exposeInt("size"),
    sha256: t.exposeString("sha256"),
  }),
});

const CapturedDiagnosticsType = builder.objectRef<AirconDiagnosticsCaptureOutput>("CapturedDiagnostics").implement({
  description: "Handle of a captured diagnostic snapshot.",
  fields: (t) => ({ file: t.exposeString("file") }),
});

const statusOrOffline = (value: Status | Offline) => ("_tag" in value ? OfflineType : StatusType);

const statusOrFailure = (value: Status | Offline | PoweredOff) => {
  if (!("_tag" in value)) return StatusType;
  return value._tag === "Offline" ? OfflineType : PoweredOffType;
};

const AttachDiagnosticsResult = builder.unionType("AttachDiagnosticsResult", {
  description: "Metadata of the attached diagnostic bundle, or the failure that stops the call.",
  types: [DiagnosticBundleType, OfflineType, AttachmentUnavailableType],
  resolveType: (value) => {
    if (!("_tag" in value)) return DiagnosticBundleType;
    return value._tag === "Offline" ? OfflineType : AttachmentUnavailableType;
  },
});

const CaptureDiagnosticsResult = builder.unionType("CaptureDiagnosticsResult", {
  description: "The captured diagnostic handle, or the failure that stops the call.",
  types: [CapturedDiagnosticsType, OfflineType],
  resolveType: (value) => ("_tag" in value ? OfflineType : CapturedDiagnosticsType),
});

const StatusResult = builder.unionType("StatusResult", {
  description: "The status of the unit, or the failure that stops the call.",
  types: [StatusType, OfflineType],
  resolveType: statusOrOffline,
});
const SetModeResult = builder.unionType("SetModeResult", {
  description: "The status of the unit, or the failure that stops the change of mode.",
  types: [StatusType, OfflineType, PoweredOffType],
  resolveType: statusOrFailure,
});

async function statusOf(session: Session<AirconContext>) {
  const result = await session.call(statusGet, {});
  return result.ok ? result.value : result.error;
}

builder.queryType({
  fields: (t) => ({
    status: t.field({ type: StatusResult, description: statusGet.description, resolve: (_, __, { session }) => statusOf(session) }),
    readings: t.field({
      type: ReadingsType,
      description: readingsList.description,
      args: { limit: t.arg.int(), cursor: t.arg.string(), where: t.arg({ type: [ReadingFilterType] }) },
      resolve: async (_, { limit, cursor, where }, { session }) => {
        const result = await session.call(readingsList, {
          ...(limit === null || limit === undefined ? {} : { limit }),
          ...(cursor === null || cursor === undefined ? {} : { cursor }),
          ...(where === null || where === undefined ? {} : { where: where.map(filterOf) }),
        });
        return result.ok ? result.value : result.error;
      },
    }),
    captureDiagnostics: t.field({
      type: CaptureDiagnosticsResult,
      description: diagnosticsCapture.description,
      resolve: async (_, __, { session }) => {
        const result = await session.call(diagnosticsCapture, {});
        return result.ok ? result.value : result.error;
      },
    }),
  }),
});

builder.mutationType({
  fields: (t) => ({
    attachDiagnostics: t.field({
      type: AttachDiagnosticsResult,
      description: diagnosticsAttach.description,
      args: { file: t.arg.string({ required: true }) },
      resolve: async (_, { file }, { session }) => {
        const result = await session.call(diagnosticsAttach, { file });
        return result.ok ? result.value : result.error;
      },
    }),
    setPower: t.field({
      type: StatusResult,
      description: powerSet.description,
      args: { on: t.arg.boolean({ required: true }) },
      resolve: async (_, args, { session }) => {
        const result = await session.call(powerSet, args);
        return result.ok ? statusOf(session) : result.error;
      },
    }),
    setMode: t.field({
      type: SetModeResult,
      description: modeSet.description,
      args: { mode: t.arg({ type: ModeType, required: true }) },
      resolve: async (_, args, { session }) => {
        const result = await session.call(modeSet, args);
        return result.ok ? statusOf(session) : result.error;
      },
    }),
    setFan: t.field({
      type: StatusResult,
      description: fanSet.description,
      args: { speed: t.arg({ type: FanSpeedType, required: true }) },
      resolve: async (_, args, { session }) => {
        const result = await session.call(fanSet, args);
        return result.ok ? statusOf(session) : result.error;
      },
    }),
    setTemperature: t.field({
      type: StatusResult,
      description: temperatureSet.description,
      args: { celsius: t.arg.float({ required: true }) },
      resolve: async (_, args, { session }) => {
        const result = await session.call(temperatureSet, args);
        return result.ok ? statusOf(session) : result.error;
      },
    }),
  }),
});

builder.subscriptionType({
  fields: (t) => ({
    statusChanged: t.field({
      type: StatusType,
      description: statusChanged.description,
      // GraphQL calls `return()` of the iterator when the client ends the subscription.
      subscribe: (_, __, { session }) => session.eventHandle(statusChanged).subscribe({}),
      resolve: (occurrence) => occurrence.data,
    }),
  }),
});

export const schema = builder.toSchema();

function maskError(error: unknown, message: string): GraphQLError {
  const cause = error instanceof GraphQLError ? error.originalError : error;
  if (!(cause instanceof CallFailureError)) return new GraphQLError(message);
  return new GraphQLError(cause.message, {
    ...(error instanceof GraphQLError ? { nodes: error.nodes, path: error.path } : {}),
    extensions: { code: cause.kind },
  });
}

/** Yoga logs one line for each request at the level `info`. The level `warn` keeps the logs of masked errors. */
export const yoga = createYoga<Context>({ schema, graphiql: false, maskedErrors: { maskError }, logging: "warn" });

/** When the client cancels the stream, Yoga cancels the subscription first, then the session closes. */
function closingSession(response: Response, session: Session<AirconContext>): Response {
  const body = response.body;
  if (body === null) return response;
  const reader = body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read();
      if (!chunk.done) return controller.enqueue(chunk.value);
      controller.close();
      await session.dispose();
    },
    async cancel(reason) {
      await reader.cancel(reason);
      await session.dispose();
    },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function graphqlApi(options: ApiOptions): (request: Request) => Promise<Response> {
  const http = httpSurface(options, "/api");
  return async (request) => {
    if (foreignOrigin(request, options)) return forbidden();
    if (new URL(request.url).pathname.startsWith("/api/")) return http(request);
    const session = openSession(options);
    let response: Response;
    try {
      response = await yoga.fetch(request, { session });
    } catch (error) {
      await session.dispose();
      throw error;
    }
    if (response.headers.get("Content-Type")?.startsWith("text/event-stream") === true) return closingSession(response, session);
    await session.dispose();
    return response;
  };
}

export function graphqlWebSocket(options: ApiOptions, server: WebSocketServer) {
  return useServer<Record<string, unknown> | undefined, { session: Session<AirconContext> }>(
    {
      onConnect: (context) => {
        const origin = context.extra.request.headers.origin;
        if (origin !== undefined && !(options.allowedOrigins ?? []).includes(origin)) return false;
        context.extra.session = openSession(options);
        return true;
      },
      onClose: async (context) => {
        await context.extra.session?.dispose();
      },
      schema,
      context: (context): Context => {
        const session = context.extra.session;
        if (session === undefined) throw new GraphQLError("The connection has no session.");
        return { session };
      },
      onNext: (_context, _id, _payload, _args, { data, errors }) =>
        errors === undefined ? undefined : { data: data ?? null, errors: errors.map((error) => maskError(error, "Unexpected error.").toJSON()) },
    },
    server,
  );
}
