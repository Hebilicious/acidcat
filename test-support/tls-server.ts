import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect as http2Connect } from "node:http2";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import type { Server as NetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import type { Duplex } from "node:stream";
import { connect as tlsConnect, TLSSocket } from "node:tls";

import { CapnpClient } from "../packages/shared-ts/src/capnp/client.ts";
import { connectCapnpTransportNode, streamCapnpTransport } from "../packages/shared-ts/src/capnp/node-transport.ts";
import type { CapnpServedConnection } from "../packages/shared-ts/src/capnp/server.ts";
import { CAPNP_TLS_ALPN, isCallFailure } from "../packages/spec-ts/src/index.ts";

export interface TlsTestCert {
  readonly cert: string;
  readonly key: string;
}

export function selfSignedCertificate(prefix = "acid-cat-tls-"): TlsTestCert {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  try {
    const key = join(directory, "key.pem");
    const cert = join(directory, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
        "-nodes", "-days", "1", "-subj", "/CN=localhost",
        "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
        "-keyout", key, "-out", cert,
      ],
      { stdio: "ignore" },
    );
    return { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export interface ServedHandle {
  readonly url: string;
  readonly close: () => Promise<void>;
}

async function httpsGet(url: string, cert: string): Promise<{ readonly status: number; readonly body: string; readonly protocol: string | null }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { ca: cert, servername: "localhost", agent: false }, (res) => {
      const protocol = res.socket instanceof TLSSocket ? res.socket.getProtocol() : null;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), protocol });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function expectTls12Rejected(url: string, cert: string): Promise<void> {
  const parsed = new URL(url);
  await assert.rejects(
    new Promise<void>((resolve, reject) => {
      const sock = tlsConnect({ host: parsed.hostname, port: Number(parsed.port), ca: cert, servername: "localhost", maxVersion: "TLSv1.2" });
      sock.once("secureConnect", () => {
        sock.destroy();
        resolve();
      });
      sock.once("error", reject);
    }),
  );
}

export async function checkTls13AndCustomListener(
  certificate: TlsTestCert,
  startTls: (handler: (request: Request) => Response, tls: { readonly cert: string; readonly key: string; readonly minVersion: "TLSv1.3" }) => Promise<ServedHandle>,
  startCustomListener: (
    handler: (request: Request) => Response,
    listener: NetServer,
    tls: { readonly cert: string; readonly key: string; readonly minVersion: "TLSv1.3" },
  ) => Promise<ServedHandle>,
): Promise<void> {
  const tls = { cert: certificate.cert, key: certificate.key, minVersion: "TLSv1.3" } as const;
  const echoUrl = (request: Request) => new Response(request.url);

  const direct = await startTls(echoUrl, tls);
  try {
    assert.match(direct.url, /^https:\/\/127\.0\.0\.1:\d+$/);
    const res = await httpsGet(`${direct.url}/ping`, certificate.cert);
    assert.equal(res.status, 200);
    assert.equal(res.protocol, "TLSv1.3");
    assert.equal(res.body, `${direct.url}/ping`);
    await expectTls12Rejected(direct.url, certificate.cert);
  } finally {
    await direct.close();
  }

  const netServer = createNetServer();
  await new Promise<void>((resolve) => netServer.listen(0, "127.0.0.1", resolve));
  const custom = await startCustomListener(echoUrl, netServer, tls);
  try {
    assert.match(custom.url, /^https:\/\/127\.0\.0\.1:\d+$/);
    const res = await httpsGet(`${custom.url}/custom`, certificate.cert);
    assert.equal(res.status, 200);
    assert.equal(res.protocol, "TLSv1.3");
    assert.equal(res.body, `${custom.url}/custom`);
  } finally {
    await custom.close();
    await new Promise<void>((resolve) => netServer.close(() => resolve()));
  }
}

export interface AlpnMuxHandle {
  readonly address: string;
  readonly port: number;
  readonly url: string;
  readonly close: () => Promise<void>;
}

export async function checkTlsAlpnMux(
  certificate: TlsTestCert,
  hooks: {
    readonly startMux: (options: {
      readonly tls: { readonly cert: string; readonly key: string; readonly minVersion: "TLSv1.3" };
      readonly handshakeTimeoutMs?: number | undefined;
    }) => Promise<AlpnMuxHandle>;
    readonly startCapnpListener: (
      listener: NetServer,
      tls: { readonly cert: string; readonly key: string; readonly minVersion: "TLSv1.3" },
    ) => Promise<{ readonly port?: number | undefined; readonly close: () => Promise<void> }>;
    readonly serveSocket: (socket: Duplex) => CapnpServedConnection;
    readonly emitTick: (message: string) => void;
    readonly capabilityId: string;
    readonly eventId: string;
  },
): Promise<void> {
  const tls = { cert: certificate.cert, key: certificate.key, minVersion: "TLSv1.3" } as const;
  const served = await hooks.startMux({ tls });
  assert.match(served.url, /^https:\/\/127\.0\.0\.1:\d+$/);

  const stalled = netConnect({ host: "127.0.0.1", port: served.port });
  stalled.resume();
  let capnpClient: CapnpClient | undefined;
  let h2Client: ReturnType<typeof http2Connect> | undefined;
  let stalledAtClose: ReturnType<typeof netConnect> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      stalled.once("connect", () => resolve());
      stalled.once("error", reject);
    });

    const clientTlsOpts = { ca: certificate.cert, servername: "localhost", ALPNProtocols: ["h2"] };
    const capnpTransport = await connectCapnpTransportNode({
      host: "127.0.0.1",
      port: served.port,
      tls: clientTlsOpts,
    });
    assert.deepEqual(clientTlsOpts.ALPNProtocols, ["h2"]);
    capnpClient = new CapnpClient(capnpTransport, { mode: "gate", bearerToken: "secret-token" });

    h2Client = http2Connect(served.url, { ca: certificate.cert, servername: "localhost", minVersion: "TLSv1.3" });
    const activeH2 = h2Client;
    const h2Response = await new Promise<{ readonly status: number; readonly alpn: string | false | null; readonly body: string }>((resolve, reject) => {
      activeH2.once("error", reject);
      const req = activeH2.request({
        ":method": "POST",
        ":path": `/acidcat/capabilities/${hooks.capabilityId}`,
        "content-type": "application/json",
      });
      let status = 0;
      const chunks: Buffer[] = [];
      req.on("response", (headers) => {
        status = Number(headers[":status"] ?? 0);
      });
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("error", reject);
      req.on("end", () => {
        const sock = activeH2.socket;
        const alpn = sock instanceof TLSSocket ? sock.alpnProtocol : null;
        resolve({ status, alpn, body: Buffer.concat(chunks).toString("utf8") });
      });
      req.end("{}");
    });
    assert.equal(h2Response.status, 200);
    assert.equal(h2Response.alpn, "h2");

    const emptyAlpnRes = await new Promise<{ readonly status: number; readonly httpVersion: string; readonly alpn: string | false | null }>((resolve, reject) => {
      const req = httpsRequest(
        `${served.url}/acidcat/capabilities`,
        { ca: certificate.cert, servername: "localhost", agent: false },
        (res) => {
          const alpn = res.socket instanceof TLSSocket ? res.socket.alpnProtocol : null;
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode ?? 0, httpVersion: res.httpVersion, alpn }));
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(emptyAlpnRes.status, 200);
    assert.equal(emptyAlpnRes.httpVersion, "1.1");
    assert.equal(emptyAlpnRes.alpn, false);

    const capnpOut = await capnpClient.invoke(hooks.capabilityId, {});
    assert.ok(!isCallFailure(capnpOut) && capnpOut.ok, `expected Cap'n Proto value, got ${JSON.stringify(capnpOut)}`);
    stalled.destroy();

    const sseReq = activeH2.request({
      ":method": "POST",
      ":path": `/acidcat/events/${hooks.eventId}`,
      "content-type": "application/json",
    });
    sseReq.end("{}");
    let sseText = "";
    const sseEnded = new Promise<string>((resolve, reject) => {
      sseReq.on("data", (chunk: Buffer) => {
        sseText += chunk.toString("utf8");
      });
      sseReq.on("error", reject);
      sseReq.on("end", () => resolve(sseText));
    });
    await new Promise<void>((resolve, reject) => {
      sseReq.once("response", (headers) => {
        if (Number(headers[":status"] ?? 0) === 200) resolve();
        else reject(new Error(`unexpected SSE status ${String(headers[":status"])}`));
      });
      sseReq.once("error", reject);
    });

    const capnpSub = await capnpClient.subscribe(hooks.eventId, {});
    assert.ok(capnpSub.ok, `expected Cap'n Proto subscription, got ${JSON.stringify(capnpSub)}`);
    const capnpIter = capnpSub.stream[Symbol.asyncIterator]();

    hooks.emitTick("before-close");
    const firstCapnp = await capnpIter.next();
    assert.equal(firstCapnp.done, false);

    stalledAtClose = netConnect({ host: "127.0.0.1", port: served.port });
    await new Promise<void>((resolve, reject) => {
      stalledAtClose?.once("connect", () => resolve());
      stalledAtClose?.once("error", reject);
    });

    const capnpDone = capnpIter.next();
    await served.close();
    stalledAtClose.destroy();

    const finalSse = await Promise.race([
      sseEnded,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SSE did not end on close")), 3000)),
    ]);
    assert.match(finalSse, /event: complete/u);
    const finalCapnp = await Promise.race([
      capnpDone,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Cap'n Proto sub did not end on close")), 3000)),
    ]);
    assert.equal(finalCapnp.done, true);
  } finally {
    stalled.destroy();
    stalledAtClose?.destroy();
    h2Client?.destroy();
    await capnpClient?.close();
    await served.close();
  }

  const timeoutServed = await hooks.startMux({ tls, handshakeTimeoutMs: 150 });
  const stalledTimeout = netConnect({ host: "127.0.0.1", port: timeoutServed.port });
  stalledTimeout.resume();
  const stalledTimeoutClosed = new Promise<void>((resolve) => {
    stalledTimeout.once("close", () => resolve());
  });
  try {
    await new Promise<void>((resolve, reject) => {
      stalledTimeout.once("connect", () => resolve());
      stalledTimeout.once("error", reject);
    });
    await Promise.race([
      stalledTimeoutClosed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("stalled TCP connection did not time out")), 2000)),
    ]);
  } finally {
    stalledTimeout.destroy();
    await timeoutServed.close();
  }

  const netServer = createNetServer();
  await new Promise<void>((resolve) => netServer.listen(0, "127.0.0.1", resolve));
  const capnpLn = await hooks.startCapnpListener(netServer, tls);
  try {
    const alpn = await new Promise<string | false | null>((resolve, reject) => {
      const sock = tlsConnect({
        host: "127.0.0.1",
        port: capnpLn.port,
        ca: certificate.cert,
        servername: "localhost",
        minVersion: "TLSv1.3",
        ALPNProtocols: [CAPNP_TLS_ALPN],
      });
      sock.once("secureConnect", () => {
        const negotiated = sock.alpnProtocol;
        sock.destroy();
        resolve(negotiated);
      });
      sock.once("error", reject);
    });
    assert.equal(alpn, CAPNP_TLS_ALPN);
  } finally {
    await capnpLn.close();
    await new Promise<void>((resolve) => netServer.close(() => resolve()));
  }

  const [serverSide, clientSide] = duplexPair();
  const servedSock = hooks.serveSocket(serverSide);
  const sockClient = new CapnpClient(streamCapnpTransport(clientSide), { mode: "gate", bearerToken: "secret-token" });
  try {
    const sockOut = await sockClient.invoke(hooks.capabilityId, {});
    assert.ok(!isCallFailure(sockOut) && sockOut.ok);
  } finally {
    await sockClient.close();
    await servedSock.closeGracefully();
  }
}
