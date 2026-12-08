import assert from "node:assert/strict";
import { test } from "node:test";

import { CallFailureError } from "@acid-cat/spec-ts";
import type { Availability, Result } from "@acid-cat/spec-ts";
import { Context, Deferred, Effect, Layer, Option, Schema, SchemaGetter, SchemaTransformation, Stream, SubscriptionRef } from "effect";

import { App, Capability, Handles, Session } from "../src/index.ts";
import { fixture, holdsLayer, position, startsLayer, Switch, switchLayer, watchersLayer } from "./fixture.ts";
import { Burnt, Lamp, lamp, lampLayer, Light, lightGet, pair, powerSet, sceneSet, Unreachable } from "./lamp.ts";

const rejection = (promise: Promise<unknown>) => promise.then(() => assert.fail("the promise must reject"), (error: unknown) => error);

const callFailure = (promise: Promise<unknown>) =>
  promise.then(
    () => assert.fail("the call must reject"),
    (error: unknown) => {
      assert.ok(error instanceof CallFailureError);
      return error;
    },
  );

const handleOf = (handles: ReadonlyMap<string, Handles.Handle>, id: string) => {
  const handle = handles.get(id);
  assert.ok(handle, `there is a handle for ${id}`);
  return handle;
};

test("handles give results, and reject call failures with their kind", async () => {
  const holding = Effect.runSync(Deferred.make<void>());
  const marker = { write: () => Deferred.succeed(holding, undefined), remove: () => Effect.void };
  const session = await Handles.open(fixture, Layer.mergeAll(switchLayer, holdsLayer(marker), watchersLayer(), startsLayer), { target: "app" });
  try {
    assert.deepEqual([...session.handles.keys()], Object.keys(session.catalog.capabilities));
    const handle = (id: string) => handleOf(session.handles, id);

    assert.deepEqual(await handle("fixture.echo").execute({ text: "hi" }), { ok: true, value: { text: "hi" } });
    assert.deepEqual(await handle("fixture.echo").invokeExternal({ text: "hi" }), { ok: true, value: { text: "hi" } });
    assert.deepEqual(await handle("fixture.refuse").execute({}), { ok: false, error: { _tag: "Refused", reason: "No." } });

    const invalid = await callFailure(handle("fixture.echo").invokeExternal({ text: 1 }));
    assert.equal(invalid.kind, "invalid-input");
    assert.equal(invalid.name, "TypeError");
    assert.equal((await callFailure(handle("fixture.crash").execute({}))).kind, "internal");

    const controller = new AbortController();
    const held = callFailure(handle("fixture.hold").execute({ key: "cancelled", marker: "holding" }, { signal: controller.signal }));
    await Effect.runPromise(Deferred.await(holding));
    controller.abort();
    const cancelled = await held;
    assert.equal(cancelled.kind, "cancelled");
    assert.equal(cancelled.name, "AbortError");
  } finally {
    await session.dispose();
  }
});

test("a handle reads its availability when it is asked, and follows it only while it has listeners", async () => {
  const switchRef = Effect.runSync(SubscriptionRef.make(position(true)));
  const turn = (on: boolean) => Effect.runSync(SubscriptionRef.set(switchRef, position(on)));
  const session = await Handles.open(fixture, Layer.mergeAll(Layer.succeed(Switch, switchRef), holdsLayer(), watchersLayer(), startsLayer), { target: "app" });
  const toggle = handleOf(session.handles, "fixture.toggle");
  assert.equal(switchRef.pubsub.subscribers.size, 0);

  turn(false);
  assert.deepEqual(toggle.availability.getSnapshot(), position(false));
  assert.equal((await callFailure(toggle.execute({}))).kind, "unavailable");

  const seen: Availability[] = [];
  const first = toggle.availability.subscribe((value) => seen.push(value));
  const second = toggle.availability.subscribe(() => undefined);
  assert.equal(switchRef.pubsub.subscribers.size, 1);
  turn(false);
  turn(true);
  turn(true);
  assert.deepEqual(seen, [position(true)]);

  first.unsubscribe();
  assert.equal(switchRef.pubsub.subscribers.size, 1);
  second.unsubscribe();
  assert.equal(switchRef.pubsub.subscribers.size, 0);
  turn(false);
  assert.deepEqual(seen, [position(true)]);

  toggle.availability.subscribe(() => undefined);
  assert.equal(switchRef.pubsub.subscribers.size, 1);
  const held = callFailure(handleOf(session.handles, "fixture.hold").execute({ key: "pending" }));
  await session.dispose();
  assert.equal(switchRef.pubsub.subscribers.size, 0);
  assert.equal((await held).kind, "cancelled");
  assert.ok(session.signal.aborted);
});

test("a handle gives the state as copies, and follows it only while it has listeners", async () => {
  const device = Context.get(Effect.runSync(Effect.scoped(Layer.build(lampLayer))), Lamp);
  const session = await Handles.open(lamp, Layer.succeed(Lamp, device), { target: "app" });
  try {
    const snapshot = session.handle(lightGet).snapshot;
    assert.ok(snapshot);
    const first = snapshot.getSnapshot();
    assert.equal(first.on, false);
    Object.assign(first, { on: true });
    assert.equal(snapshot.getSnapshot().on, false);
    assert.equal(device.light.pubsub.subscribers.size, 0);

    const seen: (typeof Light.Encoded)[] = [];
    const subscription = snapshot.subscribe((value) => seen.push(value));
    assert.equal(device.light.pubsub.subscribers.size, 1);
    await session.handle(powerSet).execute({ on: true });
    assert.deepEqual(seen.map((value) => value.on), [true]);
    const [changed] = seen;
    assert.ok(changed);
    Object.assign(changed, { on: false });
    assert.equal(snapshot.getSnapshot().on, true);

    subscription.unsubscribe();
    assert.equal(device.light.pubsub.subscribers.size, 0);
    assert.equal(handleOf(session.handles, powerSet.id).snapshot, undefined);
  } finally {
    await session.dispose();
  }
});

test("an abort during input validation cancels the call, and the capability does not run", async () => {
  let runs = 0;
  let validationStarted = () => {};
  let finished = Promise.resolve();
  const decodeLater = SchemaGetter.transformOptionalEffect((value: Option.Option<string>) =>
    Effect.promise(async () => {
      validationStarted();
      await finished;
      return value;
    }),
  );
  const Slow = Schema.String.pipe(Schema.decodeTo(Schema.String, SchemaTransformation.makeTransformation({ decode: decodeLater, encode: SchemaGetter.passthrough() })));
  const slow = Capability.make({
    id: "probe.slow",
    description: "Validate the input slowly.",
    audience: ["app"],
    input: Schema.Struct({ text: Slow }),
    run: () => Effect.sync(() => (runs += 1)).pipe(Effect.as(null)),
  });
  const session = await Handles.open(App.make({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [slow] }), Layer.empty, { target: "app" });
  const abortedDuringValidation = async (call: (signal: AbortSignal) => Promise<unknown>) => {
    const started = new Promise<void>((resolve) => (validationStarted = resolve));
    let finishValidation = () => {};
    finished = new Promise<void>((resolve) => (finishValidation = resolve));
    const controller = new AbortController();
    const called = callFailure(call(controller.signal));
    await started;
    controller.abort();
    finishValidation();
    return (await called).kind;
  };
  try {
    assert.equal(await abortedDuringValidation((signal) => handleOf(session.handles, slow.id).invokeExternal({ text: "x" }, { signal })), "cancelled");
    assert.equal(await abortedDuringValidation((signal) => session.call(slow, { text: "x" }, { signal })), "cancelled");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(runs, 0);
  } finally {
    await session.dispose();
  }
});

test("a call of a capability that finishes after a cancellation, cancelled through a handle, ends with the outcome of the capability", async () => {
  let serving = Deferred.makeUnsafe<void>();
  const serve = Capability.make({
    id: "probe.serve",
    description: "Serve until the call is cancelled, then close.",
    audience: ["app"],
    finishAfterCancel: true,
    output: Schema.Struct({ closed: Schema.Boolean }),
    run: () => Effect.suspend(() => Deferred.succeed(serving, undefined)).pipe(Effect.andThen(Session.cancelled), Effect.as({ closed: true })),
  });
  const session = await Handles.open(App.make({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [serve] }), Layer.empty, { target: "app" });
  try {
    const cancelled = async (call: (signal: AbortSignal) => Promise<Result<unknown, unknown>>) => {
      serving = Deferred.makeUnsafe<void>();
      const controller = new AbortController();
      const result = call(controller.signal);
      await Effect.runPromise(Deferred.await(serving));
      controller.abort();
      return result;
    };
    assert.deepEqual(await cancelled((signal) => session.handle(serve).execute({}, { signal })), { ok: true, value: { closed: true } });
    assert.deepEqual(await cancelled((signal) => handleOf(session.handles, serve.id).invokeExternal({}, { signal })), { ok: true, value: { closed: true } });
  } finally {
    await session.dispose();
  }
});

test("handles need a state schema that encodes synchronously, a failed open releases the services, and a session does not need it", async () => {
  const encodeLater = SchemaGetter.transformOptionalEffect((value: Option.Option<string>) => Effect.promise(async () => value));
  const Suspending = Schema.String.pipe(
    Schema.decodeTo(Schema.String, SchemaTransformation.makeTransformation({ decode: SchemaGetter.passthrough(), encode: encodeLater })),
  );
  class Label extends Context.Service<Label, SubscriptionRef.SubscriptionRef<string>>()("probe/Label") {}
  const counts = { built: 0, released: 0 };
  const labelLayer = Layer.effect(
    Label,
    Effect.acquireRelease(
      Effect.sync(() => counts.built++).pipe(Effect.andThen(SubscriptionRef.make("first"))),
      () => Effect.sync(() => counts.released++),
    ),
  );
  const app = App.make({
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: [
      Capability.make({
        id: "probe.label.get",
        description: "Read the label.",
        audience: ["app"],
        state: { schema: Suspending, value: Label },
        run: () => Effect.succeed(null),
      }),
    ],
  });

  const error = await rejection(Handles.open(app, labelLayer, { target: "app" }));
  assert.ok(error instanceof Error);
  assert.equal(error.message, "The state schema of probe.label.get does not encode synchronously. A handle needs a state schema that encodes synchronously.");
  assert.deepEqual(counts, { built: 1, released: 1 });

  const [state] = await Effect.runPromise(
    Effect.scoped(Effect.flatMap(Session.make(app, { target: "app" }), (session) => session.state("probe.label.get").pipe(Stream.take(1), Stream.runCollect))).pipe(
      Effect.provide(labelLayer),
    ),
  );
  assert.equal(state, "first");
});

test("session.handle gives a handle with the types of its capability", async () => {
  const session = await Handles.open(lamp, lampLayer, { target: "app" });
  try {
    const power = session.handle(powerSet);
    const powered: Result<null, typeof Unreachable.Type | typeof Burnt.Type> = await power.execute({ on: true });
    assert.deepEqual(powered, { ok: true, value: null });

    const scene = session.handle(sceneSet);
    const chosen: Result<null, typeof Unreachable.Type> = await scene.execute({ scene: "relax" });
    assert.deepEqual(chosen, { ok: true, value: null });

    const light = session.handle(lightGet);
    const value: Result<typeof Light.Type, typeof Unreachable.Type> = await light.execute({});
    const snapshot: typeof Light.Encoded | undefined = light.snapshot?.getSnapshot();
    assert.deepEqual(value, { ok: true, value: snapshot });
    assert.deepEqual(snapshot, { on: true, brightness: 80, kelvin: 3000, scene: "relax" });

    const wrongCalls = () => {
      // @ts-expect-error The input of lamp.power.set has `on`, a boolean.
      void power.execute({ on: "yes" });
      // @ts-expect-error The scene is one of the literals of `Scene`.
      void scene.execute({ scene: "disco" });
      // @ts-expect-error The light has no `colour`.
      void light.snapshot?.getSnapshot().colour;
    };
    void wrongCalls;
  } finally {
    await session.dispose();
  }
});

test("session.handle gives an always unavailable handle for a capability outside the target, or for a capability object that the session does not serve", async () => {
  const session = await Handles.open(lamp, lampLayer, { target: "remote" });
  try {
    const pairing = session.handle(pair);
    assert.equal(session.handles.has(pair.id), false);
    assert.equal(pairing.id, "lamp.pair");
    assert.deepEqual(pairing.availability.getSnapshot(), { available: false, reason: "There is no capability lamp.pair." });
    assert.equal(pairing.snapshot, undefined);
    for (const call of [pairing.execute({}), pairing.invokeExternal({})]) {
      assert.equal((await callFailure(call)).kind, "unknown-capability");
    }
  } finally {
    await session.dispose();
  }
});

test("session.call decodes the input with the schema of the capability, and calls only the capability object that the session serves", async () => {
  const session = await Handles.open(lamp, lampLayer, { target: "app" });
  try {
    const powered: Result<null, typeof Unreachable.Type | typeof Burnt.Type> = await session.call(powerSet, { on: true });
    assert.deepEqual(powered, { ok: true, value: null });
    assert.equal((await callFailure(session.call(powerSet, { on: "yes" }))).kind, "invalid-input");

    const copy = Capability.make({
      id: powerSet.id,
      description: powerSet.description,
      audience: powerSet.audience,
      input: Schema.Struct({ on: Schema.Boolean }),
      run: () => Effect.succeed(null),
    });
    assert.equal((await callFailure(session.call(copy, { on: true }))).kind, "unknown-capability");
    const handle = session.handle(copy);
    assert.equal(handle.availability.getSnapshot().available, false);
    assert.equal((await callFailure(handle.execute({ on: true }))).kind, "unknown-capability");
  } finally {
    await session.dispose();
  }
});

test("await using closes the promise session at the end of the block", async () => {
  let signal: AbortSignal | undefined;
  {
    await using session = await Handles.open(lamp, lampLayer, { target: "app" });
    signal = session.signal;
    assert.equal(signal.aborted, false);
  }
  assert.equal(signal.aborted, true);
});

test("the functions of a promise session work when code takes them off the session", async () => {
  const { call, dispose, handle, signal } = await Handles.open(lamp, lampLayer, { target: "app" });
  assert.deepEqual(await call(powerSet, { on: true }), { ok: true, value: null });
  assert.equal(handle(lightGet).id, "lamp.light.get");
  await dispose();
  assert.equal(signal.aborted, true);
});
