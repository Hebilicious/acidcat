import assert from "node:assert/strict";
import { request as httpsRequest } from "node:https";
import { createServer as createNetServer } from "node:net";
import type { Server as NetServer } from "node:net";
import { connect as tlsConnect, TLSSocket } from "node:tls";

export interface TlsTestCert {
  readonly cert: string;
  readonly key: string;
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
