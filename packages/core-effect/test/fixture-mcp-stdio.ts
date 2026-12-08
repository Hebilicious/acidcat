#!/usr/bin/env node
import { Session } from "../src/index.ts";
import * as NodeMcp from "../src/NodeMcp.ts";
import { fixtureLayer, POLL } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";

const textOnly = process.argv.includes("--text-only");
NodeMcp.main(fixture, fixtureLayer, { name: "fixture", version: "0.0.0", poll: POLL, textOnly, attachments: { store: Session.memoryAttachmentStore() } });
