import type { Duplex } from "node:stream";

import { serveTlsAlpnNode } from "@acid-cat/shared-ts/capnp/node-alpn";
import type { NodeAlpnRoutes, NodeAlpnWebHandler, NodeTlsAlpnServed, NodeTlsAlpnServeOptions } from "@acid-cat/shared-ts/capnp/node-alpn";
import { connectCapnpTransportNode, serveCapnpNode, serveCapnpSocket } from "@acid-cat/shared-ts/capnp/node-transport";
import type { NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions } from "@acid-cat/shared-ts/capnp/node-transport";
import type { CapnpServedConnection } from "@acid-cat/shared-ts/capnp/server";
import { CAPNP_TLS_ALPN } from "@acid-cat/spec-ts";

import type { App } from "./app.ts";
import { CapnpClient, capnpServerOptions } from "./capnp.ts";
import type { CapnpClientOptions, CapnpOptions } from "./capnp.ts";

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

export function serveCapnp<Context>(
  app: App<Context>,
  options: CapnpOptions<Context> & NodeCapnpServeOptions,
): Promise<NodeCapnpServed> {
  return serveCapnpNode(capnpServerOptions(app, options), options);
}

export function serveCapnpConnectionSocket<Context>(
  app: App<Context>,
  socket: Duplex,
  options: CapnpOptions<Context> & { readonly packed?: boolean | undefined; readonly zstd?: boolean | undefined; readonly zstdStream?: boolean | undefined },
): CapnpServedConnection {
  return serveCapnpSocket(socket, capnpServerOptions(app, options), options);
}

export function serveTlsAlpn<Context>(
  app: App<Context>,
  handler: NodeAlpnWebHandler | NodeAlpnRoutes,
  options: CapnpOptions<Context> & NodeTlsAlpnServeOptions,
): Promise<NodeTlsAlpnServed> {
  return serveTlsAlpnNode(capnpServerOptions(app, options), handler, options);
}

export async function connectCapnp(options: NodeCapnpConnectOptions & CapnpClientOptions): Promise<CapnpClient> {
  const transport = await connectCapnpTransportNode(options);
  return new CapnpClient(transport, options);
}
