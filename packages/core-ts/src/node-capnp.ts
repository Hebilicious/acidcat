import { connectCapnpTransportNode, serveCapnpNode } from "@acid-cat/shared-ts/capnp/node-transport";
import type { NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions } from "@acid-cat/shared-ts/capnp/node-transport";

import type { App } from "./app.ts";
import { CapnpClient, capnpServerOptions } from "./capnp.ts";
import type { CapnpClientOptions, CapnpOptions } from "./capnp.ts";

export type { NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions };

export function serveCapnp<Context>(
  app: App<Context>,
  options: CapnpOptions<Context> & NodeCapnpServeOptions,
): Promise<NodeCapnpServed> {
  return serveCapnpNode(capnpServerOptions(app, options), options);
}

export async function connectCapnp(options: NodeCapnpConnectOptions & CapnpClientOptions): Promise<CapnpClient> {
  const transport = await connectCapnpTransportNode(options);
  return new CapnpClient(transport, options);
}
