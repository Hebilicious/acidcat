import assert from "node:assert/strict";
import { test } from "node:test";

import { checkGoModuleCompatibility, compareGoVersions, parseGoDirective } from "./go-modules.ts";

test("compareGoVersions orders minor, patch, and prerelease versions", () => {
  assert.equal(compareGoVersions("1.26", "1.26.0"), 0);
  assert.ok(compareGoVersions("1.27", "1.26.0") > 0);
  assert.ok(compareGoVersions("1.26.1", "1.26.0") > 0);
  assert.ok(compareGoVersions("1.26rc1", "1.26.0") < 0);
  assert.ok(compareGoVersions("1.26beta1", "1.26rc1") < 0);
  assert.ok(compareGoVersions("1.21", "1.26.0") < 0);
});

test("parseGoDirective reads go directive ignoring comments", () => {
  assert.equal(parseGoDirective("module example.com/a\n\ngo 1.26.0 // minimum\n", "go.mod"), "1.26.0");
  assert.equal(parseGoDirective("module example.com/a\ngo 1.27\n", "go.mod"), "1.27");
});

test("checkGoModuleCompatibility rejects locally replaced module whose tagged go.mod exceeds core-go go version", () => {
  const problems = checkGoModuleCompatibility(
    "packages/core-go",
    {
      modulePath: "github.com/Hebilicious/acidcat/packages/core-go",
      goVersion: "1.26.0",
      requires: [{ path: "github.com/Hebilicious/acidcat/packages/catalog/go", version: "v0.6.0" }],
      replaces: [{ oldPath: "github.com/Hebilicious/acidcat/packages/catalog/go", newPath: "../catalog/go" }],
    },
    [
      {
        path: "github.com/Hebilicious/acidcat/packages/catalog/go",
        version: "v0.6.0",
        goVersion: "1.26.0",
        replaced: true,
      },
    ],
    {
      repoModulePrefix: "github.com/Hebilicious/acidcat/",
      readTaggedGoMod: (tag) => (tag === "packages/catalog/go/v0.6.0" ? "module github.com/Hebilicious/acidcat/packages/catalog/go\n\ngo 1.27\n" : undefined),
      readLocalGoMod: () => "module github.com/Hebilicious/acidcat/packages/catalog/go\n\ngo 1.26.0\n",
      readExternalModuleGoVersion: () => undefined,
    },
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /v0\.6\.0.*declares go 1\.27/);
});

test("checkGoModuleCompatibility rejects non-replaced dependency exceeding declared go version", () => {
  const problems = checkGoModuleCompatibility(
    "packages/core-go",
    {
      modulePath: "github.com/Hebilicious/acidcat/packages/core-go",
      goVersion: "1.26.0",
      requires: [{ path: "example.com/future", version: "v1.0.0" }],
      replaces: [],
    },
    [{ path: "example.com/future", version: "v1.0.0", goVersion: "1.27.0", replaced: false }],
    {
      repoModulePrefix: "github.com/Hebilicious/acidcat/",
      readTaggedGoMod: () => undefined,
      readLocalGoMod: () => undefined,
      readExternalModuleGoVersion: () => undefined,
    },
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /example\.com\/future v1\.0\.0.*declares go 1\.27\.0/);
});

test("checkGoModuleCompatibility accepts compatible tagged local-replaced module", () => {
  const problems = checkGoModuleCompatibility(
    "packages/core-go",
    {
      modulePath: "github.com/Hebilicious/acidcat/packages/core-go",
      goVersion: "1.26.0",
      requires: [{ path: "github.com/Hebilicious/acidcat/packages/catalog/go", version: "v0.7.0" }],
      replaces: [{ oldPath: "github.com/Hebilicious/acidcat/packages/catalog/go", newPath: "../catalog/go" }],
    },
    [
      {
        path: "github.com/Hebilicious/acidcat/packages/catalog/go",
        version: "v0.7.0",
        goVersion: "1.26.0",
        replaced: true,
      },
    ],
    {
      repoModulePrefix: "github.com/Hebilicious/acidcat/",
      readTaggedGoMod: (tag) => (tag === "packages/catalog/go/v0.7.0" ? "module github.com/Hebilicious/acidcat/packages/catalog/go\n\ngo 1.26.0\n" : undefined),
      readLocalGoMod: () => "module github.com/Hebilicious/acidcat/packages/catalog/go\n\ngo 1.26.0\n",
      readExternalModuleGoVersion: () => undefined,
    },
  );
  assert.deepEqual(problems, []);
});
