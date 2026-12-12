import assert from "node:assert/strict";

import { z } from "zod";

import type { Unit } from "../core-ts/aircon.ts";

export const FOREIGN_ORIGIN = "https://example.com";

export const cors = { credentials: true, exposeHeaders: ["*", "X-Request-Id"] };

export function assertCredentialHeaders(response: Response) {
  assert.equal(response.headers.get("Access-Control-Allow-Credentials"), "true");
  assert.equal(response.headers.get("Access-Control-Expose-Headers"), "X-Request-Id");
}

const AIRCON_API_CAPABILITIES = [
  "aircon.status.get",
  "aircon.status.report",
  "aircon.status.restore",
  "aircon.readings.list",
  "aircon.diagnostics.attach",
  "aircon.diagnostics.capture",
  "aircon.power.set",
  "aircon.mode.set",
  "aircon.temperature.check",
  "aircon.temperature.set",
  "aircon.fan.set",
  "aircon.schedule.set",
];

const CapabilityList = z.array(z.looseObject({ id: z.string() }));

export type RequestHandler = (request: Request) => Response | Promise<Response>;

export async function assertForeignOriginRejected(send: RequestHandler, request: Request): Promise<void> {
  const headers = new Headers(request.headers);
  headers.set("Origin", FOREIGN_ORIGIN);
  const response = await send(new Request(request, { headers }));
  assert.equal(response.status, 403);
}

export async function assertApiMountAndOrigin(send: RequestHandler, unit: Unit, foreignRequest: Request): Promise<void> {
  const base = new URL(foreignRequest.url).origin;
  const listResponse = await send(new Request(`${base}/api/capabilities`, { headers: { "X-Request-Id": "api-list-1" } }));
  assert.equal(listResponse.headers.get("X-Request-Id"), "api-list-1");
  const listed = CapabilityList.parse(await listResponse.json());
  assert.deepEqual(listed.map((entry) => entry.id), AIRCON_API_CAPABILITIES);
  const changed = await send(
    new Request(`${base}/api/capabilities/aircon.fan.set`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Request-Id": "api-call-1" },
      body: JSON.stringify({ speed: "high" }),
    }),
  );
  assert.equal(changed.headers.get("X-Request-Id"), "api-call-1");
  assert.deepEqual(await changed.json(), { ok: true, value: null });
  assert.equal(unit.state.fan, "high");
  await assertForeignOriginRejected(send, foreignRequest);
}
