import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";

import { Catalog } from "../src/index.ts";

test("Standard JSON Schema uses the input shape for calls and subscriptions and the output shape for values", () => {
  const book = z.object({
    title: z.string().default("Untitled"),
    note: z.string().nullable().meta({ description: "Shelf note" }),
  });
  const catalog = new Catalog();
  catalog.type("Book", book);
  catalog.capability("book.save", {
    description: "Save a book.",
    input: book,
    output: z.array(book),
    state: book,
    failures: { Missing: z.object({ _tag: z.literal("Missing"), book }) },
  });
  catalog.event("book.saved", { description: "A book was saved.", input: book, payload: book });

  const plain = new Catalog();
  const properties = {
    title: { type: "string", default: "Untitled" },
    note: { type: ["string", "null"], description: "Shelf note" },
  };
  const input = { type: "object", properties, required: ["note"] };
  const ref = plain.type("Book", { ...input, required: ["title", "note"], additionalProperties: false });
  plain.capability("book.save", {
    description: "Save a book.",
    input,
    output: { type: "array", items: ref },
    state: ref,
    failures: {
      Missing: {
        type: "object",
        properties: { _tag: { type: "string", const: "Missing" }, book: ref },
        required: ["_tag", "book"],
        additionalProperties: false,
      },
    },
  });
  plain.event("book.saved", { description: "A book was saved.", input, payload: ref });
  assert.equal(catalog.render(), plain.render());
  assert.deepEqual(catalog.where(book), plain.where(ref));
});

test("a Zod metadata id lifts its definition once under the registered name", () => {
  const author = z.object({ name: z.string() }).meta({ id: "Writer" });
  const catalog = new Catalog();
  catalog.type("Author", author);
  catalog.event("book.added", { description: "A book was added.", payload: z.object({ author }) });
  const plain = new Catalog();
  const ref = plain.type("Author", { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false });
  plain.event("book.added", {
    description: "A book was added.",
    payload: { type: "object", properties: { author: ref }, required: ["author"], additionalProperties: false },
  });
  assert.equal(catalog.render(), plain.render());
});

test("a converter can use one definition name for distinct input and output shapes", () => {
  const book = z.object({ copies: z.number().default(1) }).meta({ id: "Book" });
  const catalog = new Catalog();
  catalog.type("Book", book);
  catalog.capability("book.save", { description: "Save a book.", input: book, output: book });
  const plain = new Catalog();
  const properties = { copies: { type: "number", default: 1 } };
  const input = plain.type("BookInput", { type: "object", properties });
  const output = plain.type("Book", { type: "object", properties, required: ["copies"], additionalProperties: false });
  plain.capability("book.save", { description: "Save a book.", input, output });
  assert.equal(catalog.render(), plain.render());
});

test("Standard JSON Schema lifts nested definitions and leaves data in annotations intact", () => {
  const example = { type: "string" };
  const convert = (options: { target: string }) => {
    assert.equal(options.target, "draft-2020-12");
    return {
      type: "array",
      items: {
        $defs: { Code: example },
        $ref: "#/$defs/Code",
      },
      examples: [example],
    };
  };
  const source = { "~standard": { jsonSchema: { input: convert, output: convert } } };
  const catalog = new Catalog().capability("book.list", { description: "List books.", output: source });
  const plain = new Catalog();
  const items = plain.type("Code", example);
  plain.capability("book.list", { description: "List books.", output: { type: "array", items, examples: [example] } });
  assert.equal(catalog.render(), plain.render());
});
