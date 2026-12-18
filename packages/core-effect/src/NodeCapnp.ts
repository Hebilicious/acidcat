import type { Duplex } from "node:stream";

import { serveTlsAlpnNode } from "@acid-cat/shared-ts/capnp/node-alpn";
import type { NodeAlpnRoutes, NodeAlpnWebHandler, NodeTlsAlpnServed, NodeTlsAlpnServeOptions } from "@acid-cat/shared-ts/capnp/node-alpn";
import { connectCapnpTransportNode, serveCapnpNode, serveCapnpSocket } from "@acid-cat/shared-ts/capnp/node-transport";
import type { NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions } from "@acid-cat/shared-ts/capnp/node-transport";
import type { CapnpServedConnection } from "@acid-cat/shared-ts/capnp/server";
import { CAPNP_TLS_ALPN } from "@acid-cat/spec-ts";
import { Effect } from "effect";
import type { Layer, Scope } from "effect";

import type * as App from "./App.ts";
import { CapnpClient, serverOptions } from "./Capnp.ts";
import type { CapnpClientOptions, Options } from "./Capnp.ts";
import type { IncomingRequest } from "./Remote.ts";

export { CAPNP_TLS_ALPN };
export type {
  CapnpServedConnection,
  NodeAlpnRoutes,
  NodeAlpnWebHandler,
  NodeCapnpConnectOptions,
  NodeCapnpServed,
  NodeCapnpServeOptions,
  NodeTlsAlpnServed,
  NodeTlsAlpnServeOptions,
};

export function serve<R, E>(
  app: App.App<R>,
  layer: Layer.Layer<R, E, IncomingRequest>,
  options: Options & NodeCapnpServeOptions = {},
): Effect.Effect<NodeCapnpServed, Error, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () => serveCapnpNode(serverOptions(app, layer, options), options),
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    }),
    (served) => Effect.promise(() => served.close()),
  );
}

export function serveSocket<R, E>(
  app: App.App<R>,
  layer: Layer.Layer<R, E, IncomingRequest>,
  socket: Duplex,
  options: Options & { readonly packed?: boolean | undefined; readonly zstd?: boolean | undefined; readonly zstdStream?: boolean | undefined } = {},
): CapnpServedConnection {
  return serveCapnpSocket(socket, serverOptions(app, layer, options), options);
}

export function serveTlsAlpn<R, E>(
  app: App.App<R>,
  layer: Layer.Layer<R, E, IncomingRequest>,
  handler: NodeAlpnWebHandler | NodeAlpnRoutes,
  options: Options & NodeTlsAlpnServeOptions,
): Effect.Effect<NodeTlsAlpnServed, Error, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () => serveTlsAlpnNode(serverOptions(app, layer, options), handler, options),
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    }),
    (served) => Effect.promise(() => served.close()),
  );
}

export function connect(
  options: NodeCapnpConnectOptions & CapnpClientOptions,
): Effect.Effect<CapnpClient, Error, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const transport = await connectCapnpTransportNode(options);
        return new CapnpClient(transport, options);
      },
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    }),
    (client) => Effect.promise(() => client.close()),
  );
}
