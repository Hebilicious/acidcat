import assert from "node:assert/strict";
import { check, isCatalog } from "@acid-cat/toolkit";
import { Catalog } from "@acid-cat/catalog";

function fixture() {
  const catalog = new Catalog({ title: "Seed bank" });
  catalog.target("api", { surfaces: ["http"] }).target("mcp", { surfaces: ["mcp"] });
  const audience = ["api", "mcp"];
  const text = { type: "string" };
  const lot = catalog.type("Lot", {
    type: "object", properties: { batch: text, site: text }, required: ["batch"],
  });
  const seed = catalog.type("Seed", {
    type: "object",
    properties: {
      lot, name: text, genus: text, species: text, origin: text, zone: text, color: text, season: text,
      supplier: text, shelf: text, year: { type: "integer" }, viable: { type: "boolean" },
      mass: { type: "number" }, tags: { type: "array", items: text },
    },
    required: ["name", "lot"],
  });
  for (let i = 0; i < 12; i++) {
    const group = "plot" + i;
    catalog.capability(group + ".list", {
      audience, description: "List the seeds in the plot.",
      input: { type: "object", properties: { where: catalog.where(seed), cursor: text } },
    });
    for (const action of ["plant", "move", "reserve", "inspect", "collect", "store"]) {
      catalog.capability(group + "." + action, {
        audience, description: "Record the " + action + " operation.",
        input: { type: "object", properties: { seed, date: text }, required: ["seed"] },
        output: seed, failures: { MissingLot: lot, Locked: { type: "object" } },
      });
    }
    catalog.event(group + ".changed", { audience, description: "A seed changed in the plot.", payload: seed });
  }
  for (let i = 0; i < 6; i++) {
    catalog.capability("archive" + i + ".upload", {
      audience, description: "Store a seed image.",
      input: { type: "object", properties: { image: { type: "string", format: "acidcat-attachment" } }, required: ["image"] },
    });
  }
  return catalog.render();
}

export const canonical = fixture();
const parsed: unknown = JSON.parse(canonical);
assert(isCatalog(parsed));
export const catalog = parsed;
assert.deepEqual(check(catalog, canonical).errors, []);
