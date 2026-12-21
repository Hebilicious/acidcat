import assert from "node:assert/strict";
import { test } from "node:test";

import { Catalog } from "@acid-cat/catalog";
import { z } from "zod";

import { generateCapnp, isCatalog } from "../src/index.ts";

test("switching a plain catalog to Standard JSON Schema preserves the Cap'n Proto schema and locked ordinals", () => {
  const book = z.object({ title: z.string(), copies: z.number().default(1) }).meta({ id: "Book" });

  function build(standard: boolean) {
    const catalog = new Catalog().target("desk", { surfaces: ["capnp"] });
    const input = {
      type: "object",
      properties: { copies: { type: "number", default: 1 }, title: { type: "string" } },
      required: ["title"],
    };
    const ref = catalog.type("Book", standard ? book : { ...input, required: ["title", "copies"], additionalProperties: false });
    catalog.capability("library.book.add", {
      description: "Add a book.",
      audience: ["desk"],
      input: standard ? book : input,
      output: standard ? book : ref,
    });
    const document: unknown = JSON.parse(catalog.render());
    assert.ok(isCatalog(document));
    return document;
  }

  const plain = generateCapnp(build(false));
  const regenerated = generateCapnp(build(true), { lockfile: plain.lockfile });
  assert.equal(regenerated.schema, plain.schema);
  assert.equal(regenerated.lockfileText, plain.lockfileText);
});
