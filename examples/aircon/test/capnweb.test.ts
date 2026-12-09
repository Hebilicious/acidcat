import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertMixedVisibilityHttpSurface } from "./server.ts";
import { once } from "node:events";
import { after, before, test } from "node:test";

import { serve } from "@acid-cat/cli";
import type { Served } from "@acid-cat/cli";
import { newHttpBatchRpcSession, newWebSocketRpcSession } from "capnweb";
import { WebSocket as NodeWebSocket, WebSocketServer } from "ws";

import { Unit } from "../core-ts/aircon.ts";
import { READINGS } from "./server.ts";
import type { Status } from "../core-ts/catalog.generated.ts";
import { capnwebApi, capnwebWebSocket } from "../apis/capnweb.ts";
import type { AirconApi } from "../apis/capnweb.ts";
import { until } from "../../../test-support/until.ts";

const unit = new Unit();
let served: Served;
before(async () => {
  const api = capnwebApi({ unit });
  served = await serve({ "/rpc": api, "/api": api });
});
after(() => served.close());

const client = () => newHttpBatchRpcSession<AirconApi>(`${served.url}/rpc`);

test("methods give the results of the capabilities", async () => {
  assert.deepEqual(await client().setMode("heat"), { ok: false, error: { _tag: "PoweredOff" } });
  const batch = client();
  const [power, status] = await Promise.all([batch.setPower(true), batch.status()]);
  assert.deepEqual(power, { ok: true, value: null });
  assert.equal(status.ok, true);
  assert.deepEqual(await client().setMode("heat"), { ok: true, value: null });
  assert.equal(unit.state.mode, "heat");
});

test("readings gives one page of readings, with the limit and the cursor of its argument", async () => {
  assert.deepEqual(await client().readings({ limit: 3 }), { ok: true, value: { items: READINGS.slice(0, 3), nextCursor: "3" } });
  assert.deepEqual(await client().readings({ cursor: "21" }), { ok: true, value: { items: READINGS.slice(21), nextCursor: null } });
});

test("readings keeps the readings that match the filters of where", async () => {
  const where = [{ field: "fan", op: "!=", values: ["auto"] }] as const;
  assert.deepEqual(await client().readings({ where }), { ok: true, value: { items: READINGS.filter(({ fan }) => fan !== "auto").slice(0, 10), nextCursor: "10" } });
  const alerts = [{ field: "alerts", op: "=", values: ["filter"] }] as const;
  assert.deepEqual(await client().readings({ where: alerts }), { ok: true, value: { items: READINGS.filter(({ alerts: list }) => list.includes("filter")), nextCursor: null } });
  const note = [{ field: "note", op: "=", values: ["defrost"] }] as const;
  assert.deepEqual(await client().readings({ where: note }), { ok: true, value: { items: READINGS.filter(({ note: text }) => text === "defrost"), nextCursor: null } });
});

test("a call failure rejects", async () => {
  await assert.rejects(async () => await client().setTemperature(40), (error: Error) => error.message.includes("celsius"));
});

test("the HTTP surface is at /api", async () => {
  const response = await fetch(`${served.url}/api/capabilities/aircon.fan.set`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Request-Id": "capn-1" },
    body: JSON.stringify({ speed: "high" }),
  });
  assert.equal(response.headers.get("X-Request-Id"), "capn-1");
  assert.deepEqual(await response.json(), { ok: true, value: null });
  assert.equal(unit.state.fan, "high");
});

test("attachDiagnostics and captureDiagnostics share binary attachments with /api/attachments", async () => {
  const payload = new Uint8Array([0x10, 0x20, 0xf0]);
  const digest = createHash("sha256").update(payload).digest("hex");
  const uploaded = await fetch(`${served.url}/api/attachments`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-Attachment-Name": "rpc.bin" },
    body: payload,
  });
  assert.equal(uploaded.status, 201);
  const meta: unknown = await uploaded.json();
  assert.ok(typeof meta === "object" && meta !== null && "handle" in meta && typeof meta.handle === "string");
  assert.deepEqual(await client().attachDiagnostics(meta.handle), {
    ok: true,
    value: { name: "rpc.bin", mediaType: "application/octet-stream", size: payload.byteLength, sha256: digest },
  });
  const captured = await client().captureDiagnostics();
  assert.equal(captured.ok, true);
  if (!captured.ok) assert.fail("expected captured handle");
  const downloaded = await fetch(`${served.url}/api/attachments/${encodeURIComponent(captured.value.file)}`);
  assert.equal(downloaded.status, 200);
  assert.match(await downloaded.text(), /^power: /);
});


async function webSocketServer(unit: Unit, allowedOrigins: readonly string[] = []) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/rpc" });
  await once(server, "listening");
  capnwebWebSocket({ unit, allowedOrigins }, server);
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { server, url: `ws://127.0.0.1:${port}/rpc`, [Symbol.dispose]: () => server.close() };
}

test("followStatus calls the listener with each new status, and disposing its result ends the subscription", async (t) => {
  const unit = new Unit();
  using ws = await webSocketServer(unit);
  using api = newWebSocketRpcSession<AirconApi>(ws.url);
  const before = unit.statusListeners;
  const statuses: Status[] = [];
  const following = await api.followStatus((status) => void statuses.push(status));
  assert.equal(unit.statusListeners, before + 1, "the subscription has started when followStatus resolves");
  assert.deepEqual(await api.setPower(true), { ok: true, value: null });
  await until(t, () => statuses.length === 1, Boolean, { what: "the listener gets the new status" });
  assert.equal(statuses[0]?.power, true);
  following[Symbol.dispose]();
  await until(t, () => unit.statusListeners === before, Boolean, { what: "the subscription stops listening to the unit" });
  assert.equal((await api.status()).ok, true);
});

test("when the listener of the client throws, the subscription ends", async (t) => {
  const unit = new Unit();
  using ws = await webSocketServer(unit);
  using api = newWebSocketRpcSession<AirconApi>(ws.url);
  const before = unit.statusListeners;
  using _following = await api.followStatus(() => {
    throw new Error("The listener failed.");
  });
  await api.setPower(true);
  await until(t, () => unit.statusListeners === before, Boolean, { what: "the subscription stops listening to the unit" });
});

test("closing the connection closes its session, which ends each subscription of the connection", async (t) => {
  const unit = new Unit();
  using ws = await webSocketServer(unit);
  const api = newWebSocketRpcSession<AirconApi>(ws.url);
  const before = unit.statusListeners;
  await Promise.all([api.followStatus(() => undefined), api.followStatus(() => undefined)]);
  assert.equal(unit.statusListeners, before + 2);
  api[Symbol.dispose]();
  await until(t, () => unit.statusListeners === before, Boolean, { what: "closing the connection ends both subscriptions" });
});

test("a WebSocket connection from an origin that the API does not allow is closed", async () => {
  using ws = await webSocketServer(new Unit());
  const socket = new NodeWebSocket(ws.url, { origin: "https://example.com" });
  const closed: unknown[] = await once(socket, "close");
  assert.equal(closed[0], 4403);
});

test("the HTTP surface under /api answers CORS preflight and echoes Access-Control-Allow-Origin for an allowed origin", async () => {
  const origin = "https://app.example.com";
  const api = capnwebApi({ unit: new Unit(), allowedOrigins: [origin] });
  const preflight = await api(
    new Request("http://localhost/api/capabilities/aircon.status.get", {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Authorization, Content-Type" },
    }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(preflight.headers.get("Access-Control-Allow-Headers"), "Authorization, Content-Type");
  const listed = await api(new Request("http://localhost/api/capabilities", { headers: { Origin: origin } }));
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(listed.headers.get("Vary"), "Origin");
});

test("the HTTP surface under /api supports mixed-visibility per-capability auth and rate-limiting", async () => {
  const api = capnwebApi({ unit: new Unit(), adminToken: "admin-secret", powerLimit: 1 });
  await assertMixedVisibilityHttpSurface(api);
});
