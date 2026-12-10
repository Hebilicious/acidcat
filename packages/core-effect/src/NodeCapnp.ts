import { connectCapnpTransportNode, serveCapnpNode } from "@acid-cat/shared-ts/capnp/node-transport";
import type { NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions } from "@acid-cat/shared-ts/capnp/node-transport";
import { Effect } from "effect";
import type { Layer, Scope } from "effect";

import type * as App from "./App.ts";
import { CapnpClient, serverOptions } from "./Capnp.ts";
import type { CapnpClientOptions, Options } from "./Capnp.ts";
import type { IncomingRequest } from "./Remote.ts";

export type { NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions };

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
