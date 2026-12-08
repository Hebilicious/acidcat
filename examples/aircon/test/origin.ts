import assert from "node:assert/strict";

import { z } from "zod";

import type { Unit } from "../core-ts/aircon.ts";

export const FOREIGN_ORIGIN = "https://example.com";

const AIRCON_API_CAPABILITIES = [
  "aircon.status.get",
  "aircon.status.report",
  "aircon.status.restore",
  "aircon.readings.list",
  "aircon.power.set",
  "aircon.mode.set",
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
  const listed = CapabilityList.parse(await (await send(new Request(`${base}/api/capabilities`))).json());
  assert.deepEqual(listed.map((entry) => entry.id), AIRCON_API_CAPABILITIES);
  const changed = await send(
    new Request(`${base}/api/capabilities/aircon.fan.set`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ speed: "high" }),
    }),
  );
  assert.deepEqual(await changed.json(), { ok: true, value: null });
  assert.equal(unit.state.fan, "high");
  await assertForeignOriginRejected(send, foreignRequest);
}
