import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  humanCaller,
  iid,
  makeCard,
  makeFakeEventBus,
  makeFakeGitStore,
  makeMark,
} from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import { AGENT_COLOR } from "../domain/board.ts";
import { connectCards, drawCanvas, focusViewport, setHumanCanvas } from "./canvas.ts";

const harness = () => {
  const git = makeFakeGitStore({
    cards: [makeCard("a", { seq: 1 }), makeCard("b", { seq: 2 })],
    marks: [makeMark("m1", { seq: 3, author: humanCaller.instance })],
  });
  const bus = makeFakeEventBus();
  const layer = Layer.mergeAll(git.layer, bus.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { git, bus, run, fail };
};

const readOnly: Caller = { kind: "agent", instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
const noScopes: Caller = { kind: "agent", instance: iid("nobody@vps-1"), scopes: new Set() };

describe("control/canvas setHumanCanvas", () => {
  it("replaces the human canvas, publishes canvas.updated, and rejects agents", async () => {
    const { run, fail, git, bus } = harness();
    const ink = [{ id: "r1", kind: "rect", seed: 1, x1: 0, y1: 0, x2: 5, y2: 5 } as const];
    const frames = [{ id: "f1", name: "Sprint 1", x: 0, y: 0, w: 10, h: 10 }];
    expect(await run(setHumanCanvas({ ink, frames }, humanCaller))).toEqual({ seq: 4 });
    expect(await run(git.shape.snapshot())).toMatchObject({ canvasShapes: ink, canvasFrames: frames });
    expect(bus.log).toEqual([expect.objectContaining({ type: "canvas.updated", seq: 4, cardId: null, markId: null })]);
    expect(await fail(setHumanCanvas({ ink: [], frames: [] }, agentCaller))).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may edit the human canvas.",
    });
    expect((await run(git.shape.snapshot())).canvasShapes).toEqual(ink);
  });
});

describe("control/canvas connectCards", () => {
  it("connects, skips a repeat without publishing, and disconnects", async () => {
    const { run, bus } = harness();
    const added = await run(connectCards({ from: cid("a"), to: cid("b") }, agentCaller));
    expect(added).toMatchObject({ edges: [{ from: "a", to: "b" }], seq: 4 });
    expect(added.userFeedback.map((m) => m.id)).toEqual(["m1"]);
    const repeat = await run(connectCards({ from: cid("a"), to: cid("b"), action: "connect" }, agentCaller));
    expect(repeat).toEqual({ edges: [{ from: "a", to: "b" }], seq: 4, userFeedback: [] });
    const removed = await run(connectCards({ from: cid("a"), to: cid("b"), action: "disconnect" }, agentCaller));
    expect(removed).toMatchObject({ edges: [], seq: 5 });
    expect(bus.log.map((e) => [e.type, e.seq, e.cardId])).toEqual([
      ["card.placed", 4, "b"],
      ["card.placed", 5, "b"],
    ]);
  });

  it("connects with a style, restyles in place, and keeps the style on a bare re-connect", async () => {
    const { run, bus } = harness();
    const styled = { from: cid("a"), to: cid("b"), style: "sketchy", routing: "elbow", color: "#2f3cff" } as const;
    expect(await run(connectCards(styled, agentCaller))).toMatchObject({ edges: [styled], seq: 4 });
    expect(await run(connectCards({ from: cid("a"), to: cid("b") }, agentCaller))).toMatchObject({
      edges: [styled],
      seq: 4,
    });
    const restyled = await run(connectCards({ from: cid("a"), to: cid("b"), routing: "straight" }, agentCaller));
    expect(restyled).toMatchObject({ edges: [{ ...styled, routing: "straight" }], seq: 5 });
    expect(bus.log.map((e) => e.seq)).toEqual([4, 5]);
  });

  it("400s on a self edge, 404s on an unknown card, and 403s without write", async () => {
    const { fail, bus } = harness();
    expect(await fail(connectCards({ from: cid("a"), to: cid("a") }, agentCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "a card cannot connect to itself",
      issues: [{ path: "to", message: "must differ from from" }],
    });
    expect((await fail(connectCards({ from: cid("x"), to: cid("b") }, agentCaller))).message).toBe("card x not found");
    expect((await fail(connectCards({ from: cid("a"), to: cid("y") }, agentCaller))).message).toBe("card y not found");
    expect((await fail(connectCards({ from: cid("a"), to: cid("b") }, readOnly))).message).toContain(`"write"`);
    expect(bus.log).toEqual([]);
  });
});

describe("control/canvas drawCanvas", () => {
  it("adds cobalt primitives with generated ids, upserts by id, and never paints in human crimson", async () => {
    const { run, bus, git } = harness();
    const first = await run(
      drawCanvas(
        {
          primitives: [
            { kind: "rect", x: 0, y: 0, w: 100, h: 50 },
            { kind: "arrow", x: 100, y: 25, w: 80, h: 0, routing: "curved", color: "#F43F5E" },
          ],
        },
        agentCaller,
      ),
    );
    expect(first.primitives).toEqual([
      { id: "p1", kind: "rect", x: 0, y: 0, w: 100, h: 50, color: AGENT_COLOR, author: agentCaller.instance },
      {
        id: "p2",
        kind: "arrow",
        x: 100,
        y: 25,
        w: 80,
        h: 0,
        routing: "curved",
        color: AGENT_COLOR,
        author: agentCaller.instance,
      },
    ]);
    expect(first.seq).toBe(4);
    const second = await run(
      drawCanvas(
        {
          action: "add",
          primitives: [{ id: "p1", kind: "text", x: 5, y: 5, w: 1, h: 1, text: "Label", color: "#00AA88" }],
        },
        agentCaller,
      ),
    );
    expect(second.primitives.map((p) => [p.id, p.kind, p.color])).toEqual([
      ["p2", "arrow", AGENT_COLOR],
      ["p1", "text", "#00aa88"],
    ]);
    expect((await run(git.shape.snapshot())).agentPrimitives).toEqual(second.primitives);
    const none = await run(drawCanvas({}, agentCaller));
    expect(none.primitives).toEqual(second.primitives);
    expect(bus.log.map((e) => [e.type, e.cardId, e.markId])).toEqual([
      ["canvas.updated", null, null],
      ["canvas.updated", null, null],
      ["canvas.updated", null, null],
    ]);
  });

  it("clears selected ids or everything, and 403s without write", async () => {
    const { run, fail } = harness();
    await run(
      drawCanvas(
        {
          primitives: [
            { id: "a1", kind: "frame", x: 0, y: 0, w: 10, h: 10, text: "Group" },
            { id: "a2", kind: "ellipse", x: 0, y: 0, w: 10, h: 10, fillStyle: "hachure" },
          ],
        },
        agentCaller,
      ),
    );
    const some = await run(drawCanvas({ action: "clear", ids: ["a1"] }, agentCaller));
    expect(some.primitives.map((p) => p.id)).toEqual(["a2"]);
    const all = await run(drawCanvas({ action: "clear" }, agentCaller));
    expect(all.primitives).toEqual([]);
    expect((await fail(drawCanvas({ action: "clear" }, readOnly))).message).toContain(`"write"`);
  });
});

describe("control/canvas focusViewport", () => {
  it("publishes an ephemeral viewport.focus at the current seq for a card or bounds", async () => {
    const { run, bus } = harness();
    expect(await run(focusViewport({ cardId: cid("b") }, readOnly))).toEqual({
      focused: true,
      cardId: "b",
      bounds: null,
    });
    const bounds = { x: 1, y: 2, w: 3, h: 4 };
    expect(await run(focusViewport({ bounds }, readOnly))).toEqual({ focused: true, cardId: null, bounds });
    expect(bus.log).toEqual([
      {
        seq: 3,
        type: "viewport.focus",
        instance: readOnly.instance,
        at: expect.stringMatching(/^\d{4}-/),
        cardId: "b",
        markId: null,
        focus: { cardId: "b", bounds: null },
      },
      expect.objectContaining({ seq: 3, cardId: null, focus: { cardId: null, bounds } }),
    ]);
  });

  it("400s without a target, 404s on an unknown card, and 403s without read", async () => {
    const { fail, bus } = harness();
    expect(await fail(focusViewport({}, readOnly))).toMatchObject({
      _tag: "BadRequestError",
      message: "pass cardId or bounds",
      issues: [{ path: "cardId", message: "cardId or bounds is required" }],
    });
    expect((await fail(focusViewport({ cardId: cid("zz") }, readOnly))).message).toBe("card zz not found");
    expect((await fail(focusViewport({ cardId: cid("a") }, noScopes))).message).toContain(`"read"`);
    expect(bus.log).toEqual([]);
  });
});
