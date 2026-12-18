import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:https";

import { isJsonObject } from "@acid-cat/spec-ts";
import type { WebhookSigningJwk } from "@acid-cat/spec-ts";

import { selfSignedCertificate } from "../../../test-support/tls-server.ts";

export interface Received {
  readonly path: string;
  readonly headers: { readonly [name: string]: string };
  readonly body: string;
  readonly json: unknown;
}

export interface Reply {
  readonly status: number;
  readonly body?: string;
}

export type Responder = (received: Received) => Reply | Promise<Reply>;

export const agree: Responder = (received) => {
  const challenge = isJsonObject(received.json) && received.json.type === "verification" ? received.json.challenge : undefined;
  return typeof challenge === "string" ? { status: 200, body: JSON.stringify({ challenge }) } : { status: 200 };
};

export function testCertificate(): { readonly key: string; readonly cert: string } {
  return selfSignedCertificate("acid-cat-webhook-");
}

export async function startReceiver() {
  const { key, cert } = testCertificate();
  const received: Received[] = [];
  const waiters: Array<() => void> = [];
  let responder: Responder = agree;
  const server = createServer({ key, cert }, (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf-8");
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === "string") headers[name] = value;
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        json = undefined;
      }
      const request: Received = { path: incoming.url ?? "/", headers, body, json };
      received.push(request);
      waiters.splice(0).forEach((wake) => wake());
      void Promise.resolve(responder(request)).then((reply) => outgoing.writeHead(reply.status, { "Content-Type": "application/json" }).end(reply.body ?? ""));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    cert,
    port,
    received,
    url: (path: string) => `https://localhost:${port}${path}`,
    respond: (next: Responder) => void (responder = next),
    next: () => new Promise<void>((resolve) => waiters.push(resolve)),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function testSigningKey(kid: string): WebhookSigningJwk {
  const { d } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  if (d === undefined) throw new Error("Node.js gave no private key.");
  return { kty: "OKP", crv: "Ed25519", kid, d };
}
