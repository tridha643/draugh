import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { agentCaller, humanCaller, iid, makeCard, makeFakeEventBus, makeFakeBoardStore } from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import { getBoardHistory, restoreBoard } from "./history.ts";

const harness = () => {
  const cards = Array.from({ length: 45 }, (_, i) => makeCard(`c${i + 1}`, { seq: i + 1 }));
  const git = makeFakeBoardStore({ cards });
  const bus = makeFakeEventBus();
  const layer = Layer.mergeAll(git.layer, bus.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { bus, run, fail };
};

const noScopes: Caller = { kind: "agent", instance: iid("nobody@vps-1"), scopes: new Set() };

describe("control/history getBoardHistory", () => {
  it("returns the newest 40 snapshots by default, honours limit, and needs the read scope", async () => {
    const { run, fail } = harness();
    const snapshots = await run(getBoardHistory({}, agentCaller));
    expect(snapshots).toHaveLength(40);
    expect(snapshots[0]).toMatchObject({ message: "seed c45", isHead: true });
    expect(await run(getBoardHistory({ limit: 2 }, agentCaller))).toHaveLength(2);
    expect(await fail(getBoardHistory({}, noScopes))).toMatchObject({ _tag: "ForbiddenError" });
  });
});

describe("control/history restoreBoard", () => {
  it("restores for humans, publishes board.restored, and 404s an unknown snapshot", async () => {
    const { run, fail, bus } = harness();
    const [, prior] = await run(getBoardHistory({ limit: 2 }, humanCaller));
    const targetSha = prior?.sha ?? "";
    expect(await run(restoreBoard({ targetSha }, humanCaller))).toEqual({
      sha: expect.any(String),
      seq: 46,
      restoredFrom: targetSha,
    });
    expect(bus.log).toEqual([
      expect.objectContaining({ type: "board.restored", seq: 46, instance: "tri@mac", cardId: null, markId: null }),
    ]);
    expect(await fail(restoreBoard({ targetSha: "abcdef1" }, humanCaller))).toMatchObject({
      _tag: "NotFoundError",
      message: "Snapshot abcdef1 is not in this board's history. Call GET /v1/board/history first.",
    });
    expect(await fail(restoreBoard({ targetSha }, agentCaller))).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may restore board snapshots.",
    });
    expect(bus.log).toHaveLength(1);
  });
});
