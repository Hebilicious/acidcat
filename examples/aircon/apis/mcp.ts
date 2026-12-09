import { Mcp, Session } from "@acid-cat/core-effect";
import { Context, Effect, Layer, Schema, SubscriptionRef } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";

import {
  aircon,
  fanSet,
  modeSet,
  powerSet,
  readingsList,
  statusGet,
  temperatureSet,
  Unit,
  unitLayer,
} from "../core-effect/aircon.ts";

import { AirconReadingsListOutput, airconReadingsList, airconTemperatureSet, FailureOffline, FailurePoweredOff, FanSpeed, Mode, Status } from "../core-effect/catalog.generated.ts";

const GetStatus = Tool.make("get_status", {
  description: "Read the power, mode, fan speed, target temperature and room temperature of the air conditioner.",
  success: Status,
  failure: FailureOffline,
}).annotate(Tool.Readonly, true);

const SetControls = Tool.make("set_controls", {
  description:
    "Change the power, mode, fan speed and target temperature of the air conditioner in one call. A setting that is not given does not change. Gives the new status.",
  parameters: Schema.Struct({
    power: Schema.optional(Schema.Boolean),
    mode: Schema.optional(Mode),
    fan: Schema.optional(FanSpeed),
    targetCelsius: Schema.optional(airconTemperatureSet.input.schema.fields.celsius),
  }),
  success: Status,
  failure: Schema.Union([FailureOffline, FailurePoweredOff]),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

const ListReadings = Tool.make("list_readings", {
  description:
    "List the readings of the air conditioner, one each hour of the last day, the oldest first. Each filter in where keeps the readings whose field is or contains one of the values (op =), or none of them (op !=). Gives one page: give its nextCursor as the cursor to get the next page.",
  parameters: Schema.Struct({
    limit: Schema.optionalKey(airconReadingsList.input.schema.fields.limit),
    cursor: Schema.optionalKey(airconReadingsList.input.schema.fields.cursor),
    where: airconReadingsList.input.schema.fields.where,
  }),
  success: AirconReadingsListOutput,
}).annotate(Tool.Readonly, true);

export const AirconTools = Toolkit.make(GetStatus, SetControls, ListReadings);

const handlers = AirconTools.toLayer(
  Effect.gen(function* () {
    const services = yield* Effect.context<Unit>();
    const withSession = <A, E>(use: (session: Session.Session<Unit>) => Effect.Effect<A, E | Session.CallFailed>) =>
      Session.make(aircon, { target: "mcp" }).pipe(
        Effect.flatMap(use),
        // A call failure is not a failure of the tool. The server reports it as an internal error.
        Effect.catchTag("CallFailed", Effect.die),
        Effect.scoped,
        Effect.provideContext(services),
      );
    const status = (session: Session.Session<Unit>) => session.execute(statusGet, {});
    return {
      get_status: () => withSession(status),
      list_readings: (page) => withSession((session) => session.execute(readingsList, page)),
      set_controls: (controls) =>
        withSession((session) =>
          Effect.gen(function* () {
            if (controls.power !== undefined) yield* session.execute(powerSet, { on: controls.power });
            if (controls.mode !== undefined) yield* session.execute(modeSet, { mode: controls.mode });
            if (controls.fan !== undefined) yield* session.execute(fanSet, { speed: controls.fan });
            if (controls.targetCelsius !== undefined) yield* session.execute(temperatureSet, { celsius: controls.targetCelsius });
            return yield* status(session);
          }),
        ),
    };
  }),
);

export interface McpApiOptions {
  readonly allowedOrigins?: readonly string[] | undefined;
}

export function mcpApi(options: McpApiOptions = {}) {
  const allowedOrigins = [...(options.allowedOrigins ?? [])];
  const built = Effect.runSync(Effect.scoped(Layer.build(unitLayer)));
  const unit = Layer.succeedContext(built);

  const server = McpServer.toolkit(AirconTools).pipe(
    Layer.provide(handlers),
    Layer.provideMerge(
      McpServer.layerHttp({
        name: "aircon",
        version: "0.1.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
        allowedOrigins,
        extensions: Mcp.eventsExtensions,
      }),
    ),
    Layer.provide(unit),
  );
  const application = HttpRouter.toWebHandler(server, { disableLogger: true });
  const serverCard = { name: "dev.acid-cat/aircon" };
  const echoRequestId = ({ request, headers }: { readonly request: Request; readonly headers: Headers }) =>
    Effect.sync(() => {
      const requestId = request.headers.get("X-Request-Id");
      if (requestId !== null) headers.set("X-Request-Id", requestId);
    });
  const withEvents = Mcp.withEvents(aircon, unit, application.handler, { allowedOrigins, serverCard, onResponse: echoRequestId });
  const surface = Mcp.toWebHandler(aircon, unit, { name: "aircon", version: "0.1.0", allowedOrigins, path: "/capabilities/mcp", serverCard, onResponse: echoRequestId });
  const textOnly = Mcp.toWebHandler(aircon, unit, { name: "aircon", version: "0.1.0", allowedOrigins, path: "/capabilities/mcp-text", serverCard, textOnly: true, onResponse: echoRequestId });
  // For clients that still open the session with the `initialize` handshake of revision 2025-11-25 or 2025-06-18.
  const beforeHandshake = Mcp.toWebHandler(aircon, unit, { name: "aircon", version: "0.1.0", allowedOrigins, path: "/capabilities/mcp-legacy", serverCard, onResponse: echoRequestId });
  const legacy = Mcp.withHandshake(beforeHandshake);

  return {
    handler: (request: Request): Promise<Response> => {
      const path = new URL(request.url).pathname;
      if (path === "/capabilities/mcp-legacy" || path.startsWith("/capabilities/mcp-legacy/")) return legacy(request);
      if (path === "/capabilities/mcp-text" || path.startsWith("/capabilities/mcp-text/")) return textOnly(request);
      return path.startsWith("/capabilities/") ? surface(request) : withEvents(request);
    },
    statusListeners: () => SubscriptionRef.getUnsafe(Context.get(built, Unit).statusListeners),
    dispose: async () => {
      await Promise.all([withEvents.dispose(), surface.dispose(), beforeHandshake.dispose(), textOnly.dispose()]);
      await application.dispose();
    },
  };
}
