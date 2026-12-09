import { Effect, Layer, SubscriptionRef } from "effect";
import { Command, Flag, GlobalFlag } from "effect/cli";

import * as Cli from "../src/Cli.ts";
import * as NodeCli from "../src/NodeCli.ts";
import { fixture, holdsLayer, position, startsLayer, Switch, SwitchState, watchersLayer } from "./fixture.ts";

const switchFlag = GlobalFlag.Setting("switch")({
  flag: Flag.Boolean("switch").pipe(Flag.withDescription("The first position of the switch."), Flag.withDefault(true)),
});

const switchLayer = Layer.merge(
  Layer.effect(Switch, Effect.flatMap(switchFlag, (on) => SubscriptionRef.make(position(on)))),
  Layer.effect(SwitchState, Effect.flatMap(switchFlag, (on) => SubscriptionRef.make({ on }))),
);

const command = Cli.command(fixture, { name: "fixture", version: "0.0.0" }).pipe(
  Command.provide(Layer.mergeAll(switchLayer, holdsLayer(), watchersLayer(), startsLayer)),
  Command.withGlobalFlags([switchFlag]),
);

NodeCli.runCommand(command, { version: "0.0.0" });
