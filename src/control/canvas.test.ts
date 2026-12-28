import { Effect, Layer, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  humanCaller,
  iid,
  makeCard,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeMark,
} from "../../test/fakes.ts";
import { CanvasDrawRequest, MutateCanvasRequest, type Caller } from "../domain/api.ts";
import type { CanvasFrame, CanvasShape } from "../domain/canvas-shapes.ts";
import { AGENT_COLOR } from "../domain/board-values.ts";
import { shapeSeed } from "../domain/canvas.ts";
import { connectCards, drawCanvas, focusViewport, mutateCanvas, readAnnotations, setHumanCanvas } from "./canvas.ts";
import { explainWithPen } from "./pen.ts";

const harness = (
  canvas: { canvasShapes?: ReadonlyArray<CanvasShape>; canvasFrames?: ReadonlyArray<CanvasFrame> } = {},
) => {
  const git = makeFakeBoardStore({
    cards: [makeCard("a", { seq: 1 }), makeCard("b", { seq: 2 })],
    marks: [makeMark("m1", { seq: 3, author: humanCaller.instance })],
    ...canvas,
  });
  const bus = makeFakeEventBus();
  const layer = Layer.mergeAll(git.layer, bus.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { git, bus, run, fail };
};

const textPrimitive = { kind: "text", x: 0, y: 0, w: 10, h: 10, text: "t" };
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

  const box = (id: string, parentId?: string): CanvasShape => ({
    id,
    kind: "rect",
    seed: 1,
    x1: 0,
    y1: 0,
    x2: 5,
    y2: 5,
    ...(parentId === undefined ? {} : { parentId }),
  });
  const group = (id: string, parentId?: string): CanvasFrame => ({
    id,
    name: id,
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    ...(parentId === undefined ? {} : { parentId }),
  });
  const changes = { upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [] };

  it("applies a browser's changes to the latest canvas and keeps everything else on it", async () => {
    const { run, fail, git, bus } = harness({
      canvasShapes: [box("bottom"), box("theirs"), box("mine"), box("gone")],
      canvasFrames: [group("f1"), group("f2")],
    });
    const moved = { ...box("mine"), x2: 9 };
    const req = {
      upsertShapes: [moved, box("restored")],
      upsertFrames: [{ ...group("f2"), w: 20 }, group("f3")],
      deleteShapeIds: ["gone", "unknown"],
      deleteFrameIds: ["f1"],
      order: ["f2", "f3", "bottom", "restored", "mine"],
    };
    expect(await run(setHumanCanvas(req, humanCaller))).toEqual({ seq: 4 });
    const saved = await run(git.shape.snapshot());
    expect(saved.canvasShapes).toEqual([box("bottom"), box("theirs"), box("restored"), moved]);
    expect(saved.canvasFrames).toEqual([{ ...group("f2"), w: 20 }, group("f3")]);
    expect(bus.log).toEqual([expect.objectContaining({ type: "canvas.updated", seq: 4 })]);
    await run(setHumanCanvas({ ...changes, upsertShapes: [box("new"), box("bottom")] }, humanCaller));
    expect((await run(git.shape.snapshot())).canvasShapes.map((s) => s.id)).toEqual([
      "bottom",
      "theirs",
      "restored",
      "mine",
      "new",
    ]);
    expect(await fail(setHumanCanvas(changes, agentCaller))).toMatchObject({ _tag: "ForbiddenError" });
  });

  it("frees items whose frame someone else deleted or this save deletes, and refuses a frame cycle", async () => {
    const { run, fail, git } = harness({
      canvasShapes: [box("theirs", "f1"), box("inside", "f2")],
      canvasFrames: [group("f1"), group("f2"), group("nested", "f1")],
    });
    const req = { ...changes, upsertShapes: [box("mine", "deleted-by-agent")], deleteFrameIds: ["f1"] };
    await run(setHumanCanvas(req, humanCaller));
    const saved = await run(git.shape.snapshot());
    expect(saved.canvasShapes).toEqual([box("theirs"), box("inside", "f2"), box("mine")]);
    expect(saved.canvasFrames).toEqual([group("f2"), group("nested")]);
    const cycle = { ...changes, upsertFrames: [group("f2", "nested"), group("nested", "f2")] };
    expect((await fail(setHumanCanvas(cycle, humanCaller))).message).toContain("cycle");
  });

  it("leaves drawings below a reordered group when the browser has not seen them", async () => {
    const { run, git } = harness({ canvasShapes: [box("theirs"), box("a"), box("b")] });
    await run(setHumanCanvas({ ...changes, order: ["b", "a"] }, humanCaller));
    expect((await run(git.shape.snapshot())).canvasShapes.map((s) => s.id)).toEqual(["theirs", "b", "a"]);
  });

  it("refuses changes that take the canvas over its limits", async () => {
    const shapes = Array.from({ length: 2000 }, (_, i) => box(`s${i}`));
    const frames = Array.from({ length: 200 }, (_, i) => group(`f${i}`));
    const { run, fail } = harness({ canvasShapes: shapes, canvasFrames: frames });
    const add = (extra: object) => setHumanCanvas({ ...changes, ...extra }, humanCaller);
    expect((await fail(add({ upsertShapes: [box("one-more")] }))).message).toContain("at most 2000 canvas shapes");
    expect((await fail(add({ upsertFrames: [group("one-more")] }))).message).toContain("at most 200 canvas frames");
    await run(add({ upsertShapes: [box("one-more")], deleteShapeIds: ["s0"] }));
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

  it("bends an edge, keeps the bend on a bare restyle, and clears it with bend: null", async () => {
    const { run, bus } = harness();
    const bent = {
      from: cid("a"),
      to: cid("b"),
      style: "smooth",
      routing: "curved",
      bend: { dx: 0, dy: -90 },
    } as const;
    expect(await run(connectCards({ ...bent, color: "#2f3cff" }, agentCaller))).toMatchObject({
      edges: [{ ...bent, color: "#2f3cff" }],
      seq: 4,
    });
    expect((await run(connectCards({ from: cid("a"), to: cid("b"), style: "sketchy" }, agentCaller))).edges).toEqual([
      { ...bent, style: "sketchy", color: "#2f3cff" },
    ]);
    const cleared = await run(connectCards({ from: cid("a"), to: cid("b"), bend: null }, agentCaller));
    expect(cleared.edges).toEqual([{ from: "a", to: "b", style: "sketchy", routing: "curved", color: "#2f3cff" }]);
    expect(bus.log.map((e) => [e.type, e.seq])).toEqual([
      ["card.placed", 4],
      ["card.placed", 5],
      ["card.placed", 6],
    ]);
  });

  it("400s on a self edge, 404s on an unknown card, and 403s without edit", async () => {
    const { fail, bus } = harness();
    expect(await fail(connectCards({ from: cid("a"), to: cid("a") }, agentCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "a card cannot connect to itself",
      issues: [{ path: "to", message: "must differ from from" }],
    });
    expect((await fail(connectCards({ from: cid("x"), to: cid("b") }, agentCaller))).message).toBe("card x not found");
    expect((await fail(connectCards({ from: cid("a"), to: cid("y") }, agentCaller))).message).toBe("card y not found");
    expect((await fail(connectCards({ from: cid("a"), to: cid("b") }, readOnly))).message).toContain(`"edit"`);
    expect(bus.log).toEqual([]);
  });

  it("enforces tree edges: rejects multi-parent and backlinks, allows restyle and disconnect", async () => {
    const { run, fail } = harness();
    await run(connectCards({ from: cid("a"), to: cid("b") }, agentCaller));
    expect(await fail(connectCards({ from: cid("b"), to: cid("a") }, agentCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "lineage edges must form a tree: adding b -> a creates a cycle",
      issues: [{ path: "to", message: "backlink or cycle detected: a is already an ancestor of b" }],
    });
    expect(await run(connectCards({ from: cid("b"), to: cid("a"), action: "disconnect" }, agentCaller))).toMatchObject({
      edges: [{ from: "a", to: "b" }],
    });
    await run(connectCards({ from: cid("a"), to: cid("b"), action: "disconnect" }, agentCaller));
    expect(await run(connectCards({ from: cid("b"), to: cid("a") }, agentCaller))).toMatchObject({
      edges: [{ from: "b", to: "a" }],
    });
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

  it("gives a new primitive a free id after another one is cleared", async () => {
    const { run } = harness();
    const rect = { kind: "rect", x: 0, y: 0, w: 10, h: 10 } as const;
    const idsAfter = async (req: typeof CanvasDrawRequest.Type) =>
      (await run(drawCanvas(req, agentCaller))).primitives.map((p) => p.id);
    expect(await idsAfter({ primitives: [rect, rect, rect] })).toEqual(["p1", "p2", "p3"]);
    expect(await idsAfter({ action: "clear", ids: ["p1"] })).toEqual(["p2", "p3"]);
    expect(await idsAfter({ primitives: [rect, { ...rect, id: "p5" }, rect] })).toEqual(["p2", "p3", "p4", "p5", "p6"]);
  });

  it("keeps a text primitive's fontFamily and rejects unknown families", async () => {
    const { run, git } = harness();
    const out = await run(
      drawCanvas(
        {
          primitives: [
            { id: "t1", kind: "text", x: 0, y: 0, w: 120, h: 20, text: "Hand", fontFamily: "excalidraw" },
            { id: "t2", kind: "text", x: 0, y: 40, w: 120, h: 20, text: "Code", fontFamily: "mono" },
            { id: "t3", kind: "text", x: 0, y: 80, w: 120, h: 20, text: "Default" },
          ],
        },
        agentCaller,
      ),
    );
    expect(out.primitives.map((p) => [p.id, p.fontFamily])).toEqual([
      ["t1", "excalidraw"],
      ["t2", "mono"],
      ["t3", undefined],
    ]);
    expect(out.primitives[2]).not.toHaveProperty("fontFamily");
    expect((await run(git.shape.snapshot())).agentPrimitives).toEqual(out.primitives);
    expect(
      Schema.decodeUnknownExit(CanvasDrawRequest)({ primitives: [{ ...textPrimitive, fontFamily: "comic" }] })._tag,
    ).toBe("Failure");
    expect(
      Schema.decodeUnknownExit(CanvasDrawRequest)({ primitives: [{ ...textPrimitive, fontFamily: "sans" }] })._tag,
    ).toBe("Success");
  });

  it("clears selected ids or everything, and 403s without edit", async () => {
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
    expect((await fail(drawCanvas({ action: "clear" }, readOnly))).message).toContain(`"edit"`);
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

describe("control/canvas explainWithPen", () => {
  const steps = [
    { cardId: cid("b"), text: "We charge here", selector: "#pay" },
    { cardId: cid("a"), text: "Then we email" },
  ];

  it("publishes the steps to live browsers without a new seq", async () => {
    const { run, bus } = harness();
    expect(await run(explainWithPen({ steps }, agentCaller))).toEqual({ sent: 2 });
    expect(bus.log).toEqual([
      expect.objectContaining({ seq: 3, type: "pen.explain", instance: agentCaller.instance, cardId: null, steps }),
    ]);
  });

  it("sends nothing when a card is unknown or the caller can only read", async () => {
    const { fail, bus } = harness();
    const unknown = { steps: [...steps, { cardId: cid("zz"), text: "Gone" }] };
    expect((await fail(explainWithPen(unknown, agentCaller))).message).toBe("card zz not found");
    expect((await fail(explainWithPen({ steps }, readOnly))).message).toContain(`"write"`);
    expect(bus.log).toEqual([]);
  });
});

const rect = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<CanvasShape> = {}) =>
  ({ id, seed: 1, kind: "rect", x1, y1, x2, y2, ...extra }) as CanvasShape;
const toCardA = (anchor: "e" | "w" | "n") => ({ targetKind: "card", targetId: "a", anchor }) as const;

describe("control/canvas mutateCanvas", () => {
  it("creates shapes with fresh ids and seeds, coerces agent colors, commits, and publishes", async () => {
    const { run, git, bus } = harness({ canvasShapes: [rect("sh-1", 0, 0, 1, 1)] });
    const out = await run(
      mutateCanvas(
        {
          upsertShapes: [
            { kind: "rect", x1: 0, y1: 0, x2: 10, y2: 10, color: "#F43F5E" },
            { id: "sh-3", kind: "text", x: 5, y: 5, text: "hi", size: 16, color: "#ABCDEF", seed: 7 },
            { kind: "stroke", points: [[0, 0, 0.5]], size: 4 },
          ],
        },
        agentCaller,
      ),
    );
    expect(out.ink).toEqual([
      rect("sh-1", 0, 0, 1, 1),
      { id: "sh-4", seed: shapeSeed("sh-4"), kind: "rect", x1: 0, y1: 0, x2: 10, y2: 10, color: AGENT_COLOR },
      { id: "sh-3", seed: 7, kind: "text", x: 5, y: 5, text: "hi", size: 16, color: "#abcdef" },
      { id: "sh-5", seed: shapeSeed("sh-5"), kind: "stroke", points: [[0, 0, 0.5]], size: 4, color: AGENT_COLOR },
    ]);
    expect(out).toMatchObject({ frames: [], seq: 4 });
    expect(out.userFeedback.map((m) => m.id)).toEqual(["m1"]);
    expect(await run(git.shape.snapshot())).toMatchObject({ seq: 4, canvasShapes: out.ink, canvasFrames: [] });
    expect(bus.log).toEqual([expect.objectContaining({ type: "canvas.updated", seq: 4, cardId: null, markId: null })]);
  });

  it("keeps human colors, replaces by id in place, and lets the last duplicate win", async () => {
    const { run } = harness({ canvasShapes: [rect("r1", 0, 0, 1, 1), rect("r2", 0, 0, 2, 2)] });
    const out = await run(
      mutateCanvas(
        {
          upsertShapes: [
            { id: "r1", seed: 3, kind: "ellipse", x1: 0, y1: 0, x2: 5, y2: 5, color: "#f43f5e" },
            { id: "n1", seed: 4, kind: "line", x1: 0, y1: 0, x2: 1, y2: 1 },
            { id: "n1", seed: 5, kind: "line", x1: 0, y1: 0, x2: 9, y2: 9 },
          ],
        },
        humanCaller,
      ),
    );
    expect(out.ink).toEqual([
      { id: "r1", seed: 3, kind: "ellipse", x1: 0, y1: 0, x2: 5, y2: 5, color: "#f43f5e" },
      rect("r2", 0, 0, 2, 2),
      { id: "n1", seed: 5, kind: "line", x1: 0, y1: 0, x2: 9, y2: 9 },
    ]);
  });

  it("applies repeated patches in request order and keeps unpatched items in place", async () => {
    const frames = [{ id: "f", name: "Frame", x: 500, y: 500, w: 300, h: 300 }];
    const shapes = [rect("one", 0, 0, 5, 5), rect("two", 10, 10, 20, 20)];
    const { run } = harness({ canvasShapes: shapes, canvasFrames: frames });
    const out = await run(
      mutateCanvas(
        {
          patchShapes: [
            { id: "two", x1: 12 },
            { id: "two", dx: 3 },
          ],
          patchFrames: [
            { id: "f", x: 510 },
            { id: "f", dx: 5 },
          ],
        },
        humanCaller,
      ),
    );
    expect(out.ink).toEqual([shapes[0], rect("two", 15, 10, 23, 20)]);
    expect(out.frames).toEqual([{ ...frames[0], x: 515 }]);
  });

  it("translates every shape kind, carrying curves", async () => {
    const shapes: CanvasShape[] = [
      { id: "s", seed: 1, kind: "stroke", points: [[1, 2, 0.5]], size: 4 },
      { id: "t", seed: 1, kind: "text", x: 1, y: 2, text: "a", size: 10 },
      { id: "c", seed: 1, kind: "arrow", x1: 0, y1: 0, x2: 10, y2: 0, curve: { x: 5, y: 5 } },
      { id: "l", seed: 1, kind: "line", x1: 0, y1: 0, x2: 10, y2: 0 },
    ];
    const { run } = harness({ canvasShapes: shapes });
    const out = await run(
      mutateCanvas({ patchShapes: shapes.map((s) => ({ id: s.id, dx: 10, dy: -1 })) }, humanCaller),
    );
    expect(out.ink).toEqual([
      { id: "s", seed: 1, kind: "stroke", points: [[11, 1, 0.5]], size: 4 },
      { id: "t", seed: 1, kind: "text", x: 11, y: 1, text: "a", size: 10 },
      { id: "c", seed: 1, kind: "arrow", x1: 10, y1: -1, x2: 20, y2: -1, curve: { x: 15, y: 4 } },
      { id: "l", seed: 1, kind: "line", x1: 10, y1: -1, x2: 20, y2: -1 },
    ]);
    const dyOnly = await run(
      mutateCanvas(
        {
          patchShapes: [
            { id: "t", dy: 5 },
            { id: "s", dx: 1 },
          ],
        },
        humanCaller,
      ),
    );
    expect(dyOnly.ink.slice(0, 2)).toEqual([
      { id: "s", seed: 1, kind: "stroke", points: [[12, 1, 0.5]], size: 4 },
      { id: "t", seed: 1, kind: "text", x: 11, y: 6, text: "a", size: 10 },
    ]);
  });

  it("re-routes, restyles, clears curves, and re-binds an arrow onto snapped ports", async () => {
    const arrow: CanvasShape = {
      id: "a1",
      seed: 1,
      kind: "arrow",
      x1: 0,
      y1: 0,
      x2: 50,
      y2: 50,
      curve: { x: 9, y: 9 },
      strokeStyle: "sketchy",
      color: "#d62839",
      startBinding: toCardA("n"),
    };
    const { run } = harness({ canvasShapes: [arrow, rect("box", 1000, 0, 1100, 100)] });
    const out = await run(
      mutateCanvas(
        {
          patchShapes: [
            {
              id: "a1",
              routing: "elbow",
              strokeStyle: "smooth",
              curve: null,
              startBinding: toCardA("e"),
              endBinding: { targetKind: "shape", targetId: "box", anchor: "w" },
              color: "#F43F5E",
              opacity: 0.5,
            },
          ],
        },
        agentCaller,
      ),
    );
    expect(out.ink[0]).toEqual({
      id: "a1",
      seed: 1,
      kind: "arrow",
      x1: 640,
      y1: 240,
      x2: 1000,
      y2: 50,
      strokeStyle: "smooth",
      routing: "elbow",
      color: AGENT_COLOR,
      opacity: 0.5,
      startBinding: toCardA("e"),
      endBinding: { targetKind: "shape", targetId: "box", anchor: "w" },
    });
    const { run: runHuman } = harness({
      canvasShapes: [rect("h", 0, 0, 1, 1, { color: "#d62839" }), rect("bare", 0, 0, 1, 1)],
    });
    const untouched = await runHuman(
      mutateCanvas(
        {
          patchShapes: [
            { id: "h", dx: 1 },
            { id: "bare", dy: 1 },
          ],
        },
        agentCaller,
      ),
    );
    expect(untouched.ink).toEqual([rect("h", 1, 0, 2, 1, { color: "#d62839" }), rect("bare", 0, 1, 1, 2)]);
    const kept = await run(mutateCanvas({ patchShapes: [{ id: "a1", strokeWidth: 3 }] }, agentCaller));
    expect(kept.ink[0]).toMatchObject({ color: AGENT_COLOR, strokeWidth: 3, startBinding: toCardA("e") });
    const human = await run(
      mutateCanvas({ patchShapes: [{ id: "a1", color: "#f43f5e", endBinding: null }] }, humanCaller),
    );
    expect(human.ink[0]).toMatchObject({ color: "#f43f5e", x2: 1000, y2: 50 });
    expect(human.ink[0]).not.toHaveProperty("endBinding");
  });

  it("detaches the endpoints a patch moves unless it re-binds them", async () => {
    const bound: CanvasShape = {
      id: "a",
      seed: 1,
      kind: "arrow",
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      startBinding: toCardA("w"),
      endBinding: toCardA("e"),
    };
    const ends = async (patch: Record<string, unknown>) => {
      const { run } = harness({ canvasShapes: [bound] });
      const [a] = (await run(mutateCanvas({ patchShapes: [{ id: "a", ...patch }] }, humanCaller))).ink;
      return [a !== undefined && "startBinding" in a, a !== undefined && "endBinding" in a];
    };
    expect(await ends({})).toEqual([true, true]);
    expect(await ends({ dx: 5 })).toEqual([false, false]);
    expect(await ends({ dy: 5 })).toEqual([false, false]);
    expect(await ends({ x1: 5 })).toEqual([false, true]);
    expect(await ends({ y1: 5 })).toEqual([false, true]);
    expect(await ends({ x2: 5 })).toEqual([true, false]);
    expect(await ends({ y2: 5 })).toEqual([true, false]);
    expect(await ends({ dx: 5, startBinding: toCardA("n") })).toEqual([true, false]);
    const { run } = harness({ canvasShapes: [bound] });
    const [moved] = (await run(mutateCanvas({ patchShapes: [{ id: "a", x1: 7, y1: 8 }] }, humanCaller))).ink;
    expect(moved).toMatchObject({ x1: 7, y1: 8, x2: 640, y2: 240 });
  });

  it("re-homes a shape onto a card with cardId and frees it with null, on every shape kind", async () => {
    const { run } = harness({
      canvasShapes: [
        { id: "s", seed: 1, kind: "stroke", points: [], size: 2, cardId: "a" },
        { id: "t", seed: 1, kind: "text", x: 0, y: 0, text: "t", size: 2 },
        rect("r", 0, 0, 1, 1),
      ],
    });
    const moved = await run(
      mutateCanvas(
        {
          patchShapes: [
            { id: "s", cardId: null },
            { id: "t", cardId: "b" },
            { id: "r", cardId: "a" },
          ],
        },
        agentCaller,
      ),
    );
    const [s, t, r] = moved.ink;
    expect(s !== undefined && "cardId" in s).toBe(false);
    expect(t).toMatchObject({ cardId: "b" });
    expect(r).toMatchObject({ cardId: "a" });
  });

  it("rejects fields that do not apply to a shape's kind", async () => {
    const { fail, bus } = harness({
      canvasShapes: [
        { id: "s", seed: 1, kind: "stroke", points: [], size: 2 },
        { id: "t", seed: 1, kind: "text", x: 0, y: 0, text: "", size: 2 },
        rect("r", 0, 0, 1, 1),
      ],
    });
    expect(
      await fail(mutateCanvas({ patchShapes: [{ id: "s", x: 1, text: "no", opacity: 1 }] }, humanCaller)),
    ).toMatchObject({
      _tag: "BadRequestError",
      message: "shape s is a stroke; x, text does not apply",
      issues: [
        { path: "patchShapes.s.x", message: "not a stroke field" },
        { path: "patchShapes.s.text", message: "not a stroke field" },
      ],
    });
    expect((await fail(mutateCanvas({ patchShapes: [{ id: "t", x1: 1 }] }, humanCaller))).message).toBe(
      "shape t is a text; x1 does not apply",
    );
    expect((await fail(mutateCanvas({ patchShapes: [{ id: "r", size: 1 }] }, humanCaller))).message).toBe(
      "shape r is a rect; size does not apply",
    );
    expect(bus.log).toEqual([]);
  });

  it("applies kind-specific geometry overrides", async () => {
    const { run } = harness({
      canvasShapes: [
        { id: "s", seed: 1, kind: "stroke", points: [], size: 2 },
        { id: "t", seed: 1, kind: "text", x: 0, y: 0, text: "", size: 2 },
        rect("r", 0, 0, 1, 1),
      ],
    });
    const out = await run(
      mutateCanvas(
        {
          patchShapes: [
            { id: "s", size: 9, rotation: 1 },
            { id: "t", x: 4, y: 5, text: "label", size: 20 },
            { id: "r", x1: 2, y1: 3, x2: 4, y2: 5, fillStyle: "solid" },
          ],
        },
        humanCaller,
      ),
    );
    expect(out.ink).toEqual([
      { id: "s", seed: 1, kind: "stroke", points: [], size: 9, rotation: 1 },
      { id: "t", seed: 1, kind: "text", x: 4, y: 5, text: "label", size: 20 },
      { id: "r", seed: 1, kind: "rect", x1: 2, y1: 3, x2: 4, y2: 5, fillStyle: "solid" },
    ]);
  });

  it("upserts, patches, and replaces a text shape's fontFamily", async () => {
    const { run, git } = harness();
    const created = await run(
      mutateCanvas(
        {
          upsertShapes: [
            { id: "t1", kind: "text", x: 0, y: 20, text: "Sketch", size: 20, fontFamily: "excalidraw" },
            { id: "t2", kind: "text", x: 0, y: 60, text: "Plain", size: 16 },
          ],
        },
        agentCaller,
      ),
    );
    expect(created.ink.map((s) => [s.id, s.kind === "text" ? s.fontFamily : null])).toEqual([
      ["t1", "excalidraw"],
      ["t2", undefined],
    ]);
    const patched = await run(
      mutateCanvas(
        {
          patchShapes: [
            { id: "t1", fontFamily: "mono" },
            { id: "t2", fontFamily: "sans", dx: 5 },
          ],
        },
        humanCaller,
      ),
    );
    expect(patched.ink).toEqual([
      {
        id: "t1",
        seed: shapeSeed("t1"),
        kind: "text",
        x: 0,
        y: 20,
        text: "Sketch",
        size: 20,
        fontFamily: "mono",
        color: AGENT_COLOR,
      },
      {
        id: "t2",
        seed: shapeSeed("t2"),
        kind: "text",
        x: 5,
        y: 60,
        text: "Plain",
        size: 16,
        fontFamily: "sans",
        color: AGENT_COLOR,
      },
    ]);
    const replaced = await run(
      mutateCanvas({ upsertShapes: [{ id: "t1", kind: "text", x: 0, y: 20, text: "Sketch", size: 20 }] }, humanCaller),
    );
    expect(replaced.ink[0]).not.toHaveProperty("fontFamily");
    expect((await run(git.shape.snapshot())).canvasShapes).toEqual(replaced.ink);
  });

  it("rejects fontFamily on freehand strokes and unknown families", async () => {
    const { fail } = harness({ canvasShapes: [{ kind: "stroke", id: "r", seed: 1, size: 4, points: [] }] });
    expect((await fail(mutateCanvas({ patchShapes: [{ id: "r", fontFamily: "mono" }] }, humanCaller))).message).toBe(
      "shape r is a stroke; fontFamily does not apply",
    );
    const decode = Schema.decodeUnknownExit(MutateCanvasRequest);
    expect(decode({ patchShapes: [{ id: "r", fontFamily: "unknown" }] })._tag).toBe("Failure");
    expect(
      decode({ upsertShapes: [{ kind: "text", x: 0, y: 0, text: "x", size: 9, fontFamily: "unknown" }] })._tag,
    ).toBe("Failure");
  });

  it("404s on patches to unknown shapes or frames", async () => {
    const { fail } = harness({ canvasShapes: [rect("r", 0, 0, 1, 1)] });
    expect(
      await fail(mutateCanvas({ patchShapes: [{ id: "x" }, { id: "r" }, { id: "y" }] }, humanCaller)),
    ).toMatchObject({
      _tag: "NotFoundError",
      message: "shape x, y not found",
    });
    expect((await fail(mutateCanvas({ patchFrames: [{ id: "f9" }] }, humanCaller))).message).toBe("frame f9 not found");
  });

  it("deletes shapes and frames, loosening arrows bound to them", async () => {
    const arrow: CanvasShape = {
      id: "a",
      seed: 1,
      kind: "arrow",
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      startBinding: { targetKind: "shape", targetId: "r", anchor: "e" },
      endBinding: { targetKind: "frame", targetId: "f", anchor: "w" },
    };
    const { run } = harness({
      canvasShapes: [rect("r", 0, 0, 10, 10), arrow, rect("keep", 0, 0, 1, 1)],
      canvasFrames: [{ id: "f", name: "F", x: 100, y: 0, w: 10, h: 10 }],
    });
    const bound = await run(mutateCanvas({}, humanCaller));
    expect(bound.ink[1]).toMatchObject({ x1: 10, y1: 5, x2: 100, y2: 5 });
    const out = await run(mutateCanvas({ deleteShapeIds: ["r", "nope"], deleteFrameIds: ["f"] }, humanCaller));
    expect(out.frames).toEqual([]);
    expect(out.ink).toEqual([
      { id: "a", seed: 1, kind: "arrow", x1: 10, y1: 5, x2: 100, y2: 5 },
      rect("keep", 0, 0, 1, 1),
    ]);
  });

  it("upserts, patches, and moves frames, and bound arrows follow", async () => {
    const arrow: CanvasShape = {
      id: "a",
      seed: 1,
      kind: "line",
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      endBinding: { targetKind: "frame", targetId: "f", anchor: "n" },
    };
    const { run } = harness({
      canvasShapes: [arrow],
      canvasFrames: [
        { id: "f", name: "Old", x: 0, y: 0, w: 100, h: 100 },
        { id: "fr-2", name: "Taken", x: 0, y: 0, w: 1, h: 1 },
      ],
    });
    const out = await run(
      mutateCanvas(
        {
          upsertFrames: [
            { name: "New", x: 1, y: 2, w: 3, h: 4 },
            { id: "fr-2", name: "Swapped", x: 0, y: 0, w: 2, h: 2 },
          ],
          patchFrames: [
            { id: "f", name: "Renamed", w: 300, dx: 10, dy: 20 },
            { id: "fr-3", x: 50, dx: 5 },
          ],
        },
        agentCaller,
      ),
    );
    expect(out.frames).toEqual([
      { id: "f", name: "Renamed", x: 10, y: 20, w: 300, h: 100 },
      { id: "fr-2", name: "Swapped", x: 0, y: 0, w: 2, h: 2 },
      { id: "fr-3", name: "New", x: 50, y: 2, w: 3, h: 4 },
    ]);
    expect(out.ink).toEqual([{ ...arrow, x2: 160, y2: 20 }]);
  });

  it("enforces the board caps and the edit scope", async () => {
    const many = Array.from({ length: 2000 }, (_, i) => rect(`r${i}`, 0, 0, 1, 1));
    const frames = Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, name: "F", x: 0, y: 0, w: 1, h: 1 }));
    const { run, fail, bus } = harness({ canvasShapes: many, canvasFrames: frames });
    expect((await run(mutateCanvas({}, humanCaller))).ink).toHaveLength(2000);
    const over = await fail(
      mutateCanvas({ upsertShapes: [{ kind: "rect", x1: 0, y1: 0, x2: 1, y2: 1 }] }, humanCaller),
    );
    expect(over).toMatchObject({
      _tag: "BadRequestError",
      message: "a board holds at most 2000 canvas shapes",
      issues: [{ path: "shapes", message: "2001 exceeds 2000" }],
    });
    const tooManyFrames = await fail(
      mutateCanvas({ upsertFrames: [{ name: "x", x: 0, y: 0, w: 1, h: 1 }] }, humanCaller),
    );
    expect(tooManyFrames.message).toBe("a board holds at most 200 canvas frames");
    expect((await fail(mutateCanvas({}, readOnly))).message).toContain(`"edit"`);
    expect(bus.log).toHaveLength(1);
  });

  it("persists, updates, and clears sectionAnchor on canvas shapes", async () => {
    const anchor = {
      selector: "#pricing",
      textSnippet: "Pricing tiers",
      offsetX: 12,
      offsetY: 18,
      fallbackDocX: 36,
      fallbackDocY: 420,
    };
    const { run } = harness({ canvasShapes: [rect("r1", 0, 0, 10, 10, { cardId: "a", sectionAnchor: anchor })] });
    const updated = await run(
      mutateCanvas(
        {
          patchShapes: [
            {
              id: "r1",
              sectionAnchor: { ...anchor, selector: "#faq", offsetY: 24 },
            },
          ],
        },
        humanCaller,
      ),
    );
    expect(updated.ink[0]).toMatchObject({ id: "r1", sectionAnchor: { ...anchor, selector: "#faq", offsetY: 24 } });
    const cleared = await run(mutateCanvas({ patchShapes: [{ id: "r1", sectionAnchor: null }] }, humanCaller));
    expect(cleared.ink[0]).not.toHaveProperty("sectionAnchor");
  });
});

describe("control/canvas readAnnotations", () => {
  it("returns the spatial annotations view and needs read", async () => {
    const { run, fail } = harness({ canvasShapes: [rect("r", 0, 0, 10, 10, { cardId: "a" })] });
    const view = await run(readAnnotations({ cardId: cid("a") }, readOnly));
    expect(view).toMatchObject({ seq: 3, marks: [], shapes: [{ id: "r", bounds: { x: 0, y: 0, w: 10, h: 10 } }] });
    expect((await run(readAnnotations({}, readOnly))).marks.map((m) => m.id)).toEqual(["m1"]);
    expect((await fail(readAnnotations({}, noScopes))).message).toContain(`"read"`);
  });
});

describe("canvas structure and typography", () => {
  const frame = { id: "root", name: "Root", x: 10, y: 20, w: 300, h: 220, clip: true };
  const inner = { ...frame, id: "inner", parentId: "root", x: 15, y: 25 };
  const node = {
    id: "n",
    kind: "note",
    x1: 20,
    y1: 30,
    x2: 170,
    y2: 45,
    label: "Quick",
    parentId: "inner",
    groupId: "pair",
    autoSize: true,
  } as const;
  const path = {
    id: "p",
    kind: "line",
    x1: 50,
    y1: 90,
    x2: 105,
    y2: 90,
    waypoints: [{ x: 79, y: 118 }],
    spline: "cubic",
    parentId: "inner",
    groupId: "pair",
  } as const;
  it("moves a nested subtree once, including its grouped path, and lifts children when removing containers", async () => {
    const { run } = harness();
    const send = (r: MutateCanvasRequest) => run(mutateCanvas(r, agentCaller));
    const first = await send({ upsertFrames: [frame, inner], upsertShapes: [node, path] });
    expect(first.ink[0]).toMatchObject({ y2: 81 });
    const moved = await send({ patchFrames: [{ id: "root", dx: 5, dy: 8 }] });
    expect(moved.frames).toMatchObject([
      { x: 15, y: 28 },
      { x: 20, y: 33 },
    ]);
    expect(moved.ink).toMatchObject([
      { x1: 25, y1: 38 },
      { x1: 55, y1: 98, waypoints: [{ x: 84, y: 126 }] },
    ]);
    expect(
      (
        await send({
          patchShapes: [
            { id: "p", dx: 3 },
            { id: "p", dy: 7 },
          ],
        })
      ).ink,
    ).toMatchObject([
      { x1: 28, y1: 45 },
      { x1: 58, y1: 105, waypoints: [{ x: 87, y: 133 }] },
    ]);
    expect((await send({ deleteFrameIds: ["inner"] })).ink).toMatchObject([{ parentId: "root" }, { parentId: "root" }]);
    const detached = await send({ deleteFrameIds: ["root"] });
    expect(detached.ink[0]).not.toHaveProperty("parentId");
    const ungrouped = await send({
      patchShapes: [
        { id: "n", groupId: null },
        { id: "p", dx: 30 },
      ],
    });
    expect(ungrouped.ink).toMatchObject([{ x1: 28 }, { x1: 88 }]);
  });
  it("supports group moves across frames and detaching nested frames", async () => {
    const { run } = harness();
    const send = (r: MutateCanvasRequest) => run(mutateCanvas(r, humanCaller));
    await send({
      upsertFrames: [{ ...frame, groupId: "mixed" }, inner],
      upsertShapes: [
        { ...node, parentId: "inner" },
        { ...path, groupId: "mixed" },
      ],
    });
    const moved = await send({ patchShapes: [{ id: "p", dx: 3, dy: 4 }] });
    expect(moved.frames).toMatchObject([
      { x: 13, y: 24 },
      { x: 18, y: 29 },
    ]);
    expect(moved.ink).toMatchObject([
      { x1: 23, y1: 34 },
      { x1: 53, y1: 94 },
    ]);
    const detached = await send({
      patchFrames: [{ id: "inner", parentId: null }],
      patchShapes: [{ id: "p", parentId: null }],
    });
    expect(detached.frames[1]).not.toHaveProperty("parentId");
    expect(detached.ink[1]).not.toHaveProperty("parentId");
    const final = await send({ patchFrames: [{ id: "inner", parentId: "root" }] });
    expect(final.frames[1]).toMatchObject({ parentId: "root" });
    expect((await send({ deleteFrameIds: ["root", "inner"] })).ink[0]).not.toHaveProperty("parentId");
  });
  it("rejects cycles, orphans, and edits under locks atomically", async () => {
    const { run, fail, git } = harness();
    const before = await run(
      mutateCanvas(
        { upsertFrames: [{ ...frame, locked: true }, inner], upsertShapes: [node, { ...path, locked: true }] },
        agentCaller,
      ),
    );
    for (const req of [
      { deleteFrameIds: ["root"] },
      { deleteShapeIds: ["n"] },
      { patchFrames: [{ id: "inner", dx: 5 }] },
      { patchShapes: [{ id: "p", dy: 3 }] },
      { upsertShapes: [path] },
    ]) {
      expect((await fail(mutateCanvas(req, agentCaller))).message).toContain("unlock");
    }
    expect((await run(git.shape.snapshot())).seq).toBe(before.seq);
    await run(mutateCanvas({ patchFrames: [{ id: "root", locked: false }] }, agentCaller));
    expect((await fail(mutateCanvas({ deleteShapeIds: ["p"] }, agentCaller))).message).toContain("unlock");
    await run(mutateCanvas({ patchShapes: [{ id: "p", locked: false }] }, agentCaller));
    expect(
      (await fail(mutateCanvas({ patchFrames: [{ id: "root", parentId: "inner" }] }, agentCaller))).message,
    ).toContain("cycle");
    expect((await fail(mutateCanvas({ patchShapes: [{ id: "p", parentId: "bad" }] }, agentCaller))).message).toContain(
      "missing parent",
    );
    expect((await fail(setHumanCanvas({ ink: [], frames: [inner] }, humanCaller))).message).toContain("missing parent");
  });
  it("applies a single translation when descendants also have style or position patches", async () => {
    const { run, fail } = harness();
    const send = (req: MutateCanvasRequest) => run(mutateCanvas(req, agentCaller));
    await send({ upsertFrames: [frame, inner], upsertShapes: [node, path] });
    const result = await send({
      patchFrames: [
        { id: "root", dx: 7 },
        { id: "inner", dx: 7 },
      ],
      patchShapes: [
        { id: "n", dy: 4 },
        { id: "p", strokeStyle: "dotted" },
      ],
    });
    expect(result.frames[1]).toMatchObject({ x: 22, y: 25 });
    expect(result.ink[1]).toMatchObject({ x1: 50, y1: 94, strokeStyle: "dotted" });
    await send({ patchShapes: [{ id: "p", locked: true }] });
    expect((await fail(mutateCanvas({ patchShapes: [{ id: "n", dx: 1 }] }, agentCaller))).message).toContain("unlock");
  });
  it("lets the agent turn a pen stroke into a highlighter and keeps arrow endpoints fixed when sizing labels", async () => {
    const { run } = harness();
    const send = (req: MutateCanvasRequest) => run(mutateCanvas(req, agentCaller));
    await send({
      upsertShapes: [
        { kind: "stroke", id: "s", size: 3, points: [[0, 0, 0.5]] },
        { kind: "arrow", id: "a", x1: 2, y1: 4, x2: 99, y2: 4, label: "caption", autoSize: true },
      ],
    });
    const result = await send({ patchShapes: [{ id: "s", highlighter: true }] });
    expect(result.ink).toMatchObject([{ highlighter: true }, { y1: 4, y2: 4 }]);
  });
  it("keeps styled runs through restyles and removes stale formatting on replacement", async () => {
    const { run } = harness();
    const richText = [{ text: "Quick", bold: true }];
    const created = await run(
      mutateCanvas(
        {
          upsertFrames: [frame, inner],
          upsertShapes: [
            { ...node, richText },
            { ...path, label: "A", autoSize: true, richText: [{ text: "A" }] },
            { id: "t", kind: "text", text: "Quick", x: 0, y: 0, size: 20, richText },
          ],
        },
        agentCaller,
      ),
    );
    expect(created.ink[1]).toMatchObject({ y2: 90 });
    const revised = await run(
      mutateCanvas(
        {
          patchShapes: [
            { id: "n", fontFamily: "serif" },
            { id: "p", label: "B" },
            { id: "t", text: "Done" },
          ],
        },
        agentCaller,
      ),
    );
    expect(revised.ink[0]).toMatchObject({ richText, fontFamily: "serif" });
    expect(revised.ink[1]).not.toHaveProperty("richText");
    expect(revised.ink[2]).not.toHaveProperty("richText");
  });
});
