import assert from "node:assert/strict";
import cases from "./http-refresh.json" with { type: "json" };

interface RefreshOptions {
  headers(): Record<string, string>;
  onResponse(response: { readonly status: number }): void;
  onUnauthorized(id: string): boolean;
}

export async function checkHttpRefresh(invoke: (id: string, options: RefreshOptions) => Promise<number>) {
  for (const item of cases) {
    let role = item.initial;
    const calls: string[] = [];
    const statuses: number[] = [];
    const result = await invoke(item.id, {
      headers: () => role ? { Authorization: `Bearer ${role}` } : {},
      onResponse: ({ status }) => void statuses.push(status),
      onUnauthorized: (id) => {
        calls.push(id);
        role = item.refreshed;
        return item.retry;
      },
    });
    assert.deepEqual(calls, Array.from({ length: item.hooks }, () => item.id));
    assert.deepEqual(statuses, item.statuses);
    assert.equal(result, statuses.at(-1));
  }
}
