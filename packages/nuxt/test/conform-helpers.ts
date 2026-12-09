import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Check } from "@acid-cat/cli";
import { expect } from "vite-plus/test";

export const ALLOWED_ORIGIN = "https://allowed.acid-cat.invalid";

const repoRoot = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const fixtureCatalogPath = path.join(repoRoot, "packages/cli/conformance/fixture.acidcat.json");

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createWebMcpConformCatalog(tag: string): { readonly catalogPath: string; readonly cleanup: () => void } {
  const raw = readFileSync(fixtureCatalogPath, "utf-8");
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !isRecord(parsed.targets)) {
    throw new Error("Unexpected fixture.acidcat.json shape.");
  }
  const targets = Object.fromEntries(
    Object.entries(parsed.targets).map(([name, target]) => {
      if (name === "app" && isRecord(target) && Array.isArray(target.surfaces)) {
        const existing = target.surfaces.filter((item): item is string => typeof item === "string");
        const surfaces = existing.includes("http") ? existing : ["http", ...existing];
        return [name, { ...target, surfaces }];
      }
      return [name, target];
    }),
  );
  const next = { ...parsed, targets };
  const tmpDir = path.join(repoRoot, ".tmp");
  mkdirSync(tmpDir, { recursive: true });
  const catalogPath = path.join(tmpDir, `nuxt-conform-${tag}-${process.pid}.acidcat.json`);
  writeFileSync(catalogPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return {
    catalogPath,
    cleanup: () => {
      rmSync(catalogPath, { force: true });
    },
  };
}

export function assertConforms(results: readonly Check[], minimum: number): void {
  const failed = results.filter((result) => !result.passed);
  expect(
    failed.map((result) => `${result.surface}: ${result.name}: ${result.detail ?? "failed"}`),
  ).toStrictEqual([]);
  expect(results.filter((result) => result.warning === true)).toStrictEqual([]);
  expect(results.length).toBeGreaterThanOrEqual(minimum);
}
