import { mkdirSync, writeFileSync } from "node:fs";

import { fixture, generateCapnp } from "@acid-cat/toolkit";
import { codecBindings } from "@acid-cat/toolkit/capnp-bindings";

mkdirSync(".out", { recursive: true });

const full = generateCapnp(fixture, { targets: ["api"] });
writeFileSync(".out/fixture.capnp", full.schema, "utf-8");
writeFileSync(".out/fixture.capnp.lock.json", full.lockfileText, "utf-8");
writeFileSync(".out/fixture.bindings.json", codecBindings(".out/fixture.capnp", full), "utf-8");

const messages = generateCapnp(fixture, { targets: ["api"], lockfile: full.lockfile, messagesOnly: true });
writeFileSync(".out/fixture-messages.capnp", messages.schema, "utf-8");
writeFileSync(".out/fixture.capnp.lock.json", messages.lockfileText, "utf-8");
writeFileSync(".out/fixture-messages.bindings.json", codecBindings(".out/fixture-messages.capnp", messages), "utf-8");
