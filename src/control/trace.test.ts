import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { agentCaller, iid, makeCard, makeFakeEventBus, makeFakeBoardStore } from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import type { TraceStep } from "../domain/trace.ts";
import { readTrace, syncTrace } from "./trace.ts";

const step = (title: string, extra: Partial<TraceStep> = {}): TraceStep => ({ kind: "tool", title, ...extra });

const harness = (trace: ReadonlyArray<TraceStep> = []) => {
  const git = makeFakeBoardStore({ cards: [makeCard("a", { seq: 3 })], trace });
  const bus = makeFakeEventBus();
  const layer = Layer.mergeAll(git.layer, bus.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { bus, run, fail };
};

const scoped = (...scopes: ReadonlyArray<"read" | "write">): Caller => ({
  kind: "agent",
  instance: iid("limited@vps-1"),
  scopes: new Set(scopes),
});

describe("control/trace readTrace", () => {
  it("returns the newest steps with the total, and needs the read scope", async () => {
    const { run, fail } = harness([step("a"), step("b"), step("c")]);
    expect(await run(readTrace({}, scoped("read")))).toEqual({ steps: [step("a"), step("b"), step("c")], count: 3 });
    expect(await run(readTrace({ limit: 1 }, scoped("read")))).toEqual({ steps: [step("c")], count: 3 });
    expect(await fail(readTrace({}, scoped("write")))).toMatchObject({ _tag: "ForbiddenError" });
    expect((await fail(readTrace({}, scoped("write")))).message).toContain(`"read"`);
  });
});

describe("control/trace syncTrace", () => {
  it("merges the steps, publishes an ephemeral trace.updated at the current seq, and needs the write scope", async () => {
    const { run, fail, bus } = harness([step("old", { source: "t1" }), step("kept")]);
    expect(await run(syncTrace({ source: "t1", steps: [step("new"), step("newer")] }, agentCaller))).toEqual({
      added: 2,
      count: 3,
    });
    expect(await run(readTrace({}, agentCaller))).toEqual({
      steps: [step("kept"), step("new", { source: "t1" }), step("newer", { source: "t1" })],
      count: 3,
    });
    expect(bus.log).toEqual([
      {
        seq: 3,
        type: "trace.updated",
        instance: agentCaller.instance,
        authorKind: "agent",
        at: expect.stringMatching(/^\d{4}-/),
        cardId: null,
        markId: null,
      },
    ]);
    expect(await fail(syncTrace({ steps: [step("x")] }, scoped("read")))).toMatchObject({ _tag: "ForbiddenError" });
    expect((await fail(syncTrace({ steps: [] }, scoped("read")))).message).toContain(`"write"`);
    expect(await run(readTrace({}, agentCaller))).toMatchObject({ count: 3 });
    expect(bus.log).toHaveLength(1);
  });
});
