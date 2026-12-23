import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  DEFAULT_FRAME,
  humanCaller,
  iid,
  makeCard,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeMark,
} from "../../test/fakes.ts";
import type { AnnotateRequest, Caller } from "../domain/api.ts";
import type { CanvasShape } from "../domain/canvas-shapes.ts";
import { shapeSeed } from "../domain/canvas.ts";
import { withLegacyCallouts } from "../domain/annotation-parts.ts";
import { AGENT_COLOR } from "../domain/board-values.ts";
import { annotateBoard } from "./annotate.ts";
import { mutateCanvas, readAnnotations, setHumanCanvas } from "./canvas.ts";

const harness = (canvasShapes: ReadonlyArray<CanvasShape> = []) => {
  const git = makeFakeBoardStore({
    cards: [makeCard("a"), makeCard("b", { frame: { ...DEFAULT_FRAME, x: 1000, w: 200, h: 100 } })],
    marks: [makeMark("m1", { seq: 3, anchor: { x: 2000, y: 2000 } })],
    canvasShapes,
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
const onA = { kind: "card", id: "a" } as const;
const section = { kind: "section", cardId: cid("a"), selector: "#chart", textSnippet: "Revenue" } as const;
const callout = (
  fields: Partial<Omit<Extract<AnnotateRequest, { kind: "callout" }>, "kind">> = {},
): AnnotateRequest => ({
  kind: "callout",
  target: onA,
  text: "fix",
  ...fields,
});
const highlight = (
  fields: Partial<Omit<Extract<AnnotateRequest, { kind: "highlight" }>, "kind">> = {},
): AnnotateRequest => ({
  kind: "highlight",
  targets: [onA],
  ...fields,
});
const byId = (ink: ReadonlyArray<CanvasShape>) => new Map(ink.map((s) => [s.id, s]));

describe("control/annotate callout", () => {
  it("places a label beside the target with a sketchy arrow bound to the facing ports", async () => {
    const { run, bus } = harness();
    const view = await run(annotateBoard(callout(), agentCaller));
    expect(view.annotation).toEqual({
      id: "an-1",
      kind: "callout",
      side: "right",
      shapeIds: ["an-1-label", "an-1-arrow"],
      frameIds: [],
    });
    const shapes = byId(view.ink);
    expect(shapes.get("an-1-label")).toEqual({
      id: "an-1-label",
      annotation: { id: "an-1", kind: "callout", partId: "an-1-label", cardIds: ["a"] },
      kind: "text",
      x: 704,
      y: 246,
      text: "fix",
      size: 16,
      seed: expect.any(Number),
      color: AGENT_COLOR,
    });
    expect(shapes.get("an-1-arrow")).toMatchObject({
      kind: "arrow",
      x1: 704,
      y1: 240,
      x2: 640,
      y2: 240,
      strokeStyle: "sketchy",
      routing: "straight",
      color: AGENT_COLOR,
      startBinding: { targetKind: "shape", targetId: "an-1-label", anchor: "w" },
      endBinding: { targetKind: "card", targetId: "a", anchor: "e" },
    });
    expect(view.userFeedback.map((m) => m.id)).toEqual(["m1"]);
    expect(bus.log).toEqual([expect.objectContaining({ type: "canvas.updated", cardId: null })]);
  });

  it("boxes the label for style 'box' and honors an explicit side", async () => {
    const { run } = harness();
    const boxed = byId((await run(annotateBoard(callout({ style: "box" }), agentCaller))).ink);
    expect(boxed.get("an-1-box")).toMatchObject({ kind: "rect", x1: 704, y1: 218, x2: 752, y2: 262 });
    expect(boxed.get("an-1-label")).toMatchObject({ x: 716, y: 246 });
    expect(boxed.get("an-1-arrow")).toMatchObject({
      startBinding: { targetKind: "shape", targetId: "an-1-box", anchor: "w" },
    });
    const above = await run(annotateBoard(callout({ side: "top", id: "up" }), agentCaller));
    expect(above.annotation.side).toBe("top");
    expect(byId(above.ink).get("up-label")).toMatchObject({ x: 308, y: -68 });
    expect(byId(above.ink).get("up-arrow")).toMatchObject({
      startBinding: { anchor: "s" },
      endBinding: { targetKind: "card", targetId: "a", anchor: "n" },
    });
  });

  it("re-lays an annotation by id without tripping over its own parts", async () => {
    const blocker: CanvasShape = { id: "why-extra", kind: "rect", seed: 1, x1: 704, y1: 230, x2: 728, y2: 250 };
    const own: CanvasShape = {
      ...blocker,
      id: "why",
      annotation: { id: "why", kind: "highlight", partId: "why", cardIds: ["a"] },
    };
    const { run } = harness([own]);
    const first = await run(annotateBoard(callout({ id: "why" }), agentCaller));
    expect(first.annotation.side).toBe("right");
    const again = await run(annotateBoard(callout({ id: "why", text: "fix!" }), agentCaller));
    expect(again.annotation.side).toBe("right");
    expect(again.ink.filter((s) => s.id === "why-label")).toHaveLength(1);
    const blocked = harness([blocker]);
    expect((await blocked.run(annotateBoard(callout({ id: "why" }), agentCaller))).annotation.side).toBe("bottom");
  });

  it("returns the entire callout for its card and drops obsolete parts when retargeted", async () => {
    const { run } = harness();
    const id = "why";
    const around = async (card: string) =>
      (await run(readAnnotations({ cardId: cid(card) }, readOnly))).shapes.map((s) => s.id);
    await run(annotateBoard(callout({ id, style: "box" }), agentCaller));
    expect(await around("a")).toEqual(["why-box", "why-label", "why-arrow"]);
    await run(annotateBoard(callout({ id, target: section, style: "box" }), agentCaller));
    expect(await around("a")).toEqual(["why-box", "why-label", "why-arrow", "why-section"]);
    const plain = await run(annotateBoard(callout({ id, target: { kind: "card", id: "b" } }), agentCaller));
    expect(plain.ink.map((s) => s.id)).toEqual(["why-label", "why-arrow"]);
    expect(await around("a")).toEqual([]);
    expect(await around("b")).toEqual(["why-label", "why-arrow"]);
    expect(plain.ink[1]).toMatchObject({ startBinding: { targetId: "why-label" }, endBinding: { targetId: "b" } });
    const { annotation: _owner, ...label } = plain.ink[0]!;
    const edit = {
      upsertShapes: [{ ...label, opacity: 0.5 }],
      upsertFrames: [],
      deleteShapeIds: [],
      deleteFrameIds: [],
    };
    await run(setHumanCanvas(edit, humanCaller));
    expect(await around("a")).toEqual([]);
    expect((await run(readAnnotations({ cardId: cid("b") }, readOnly))).shapes).toMatchObject([
      { id: "why-label", opacity: 0.5, annotation: { id, cardIds: ["b"] } },
      { id: "why-arrow", annotation: { id, cardIds: ["b"] } },
    ]);
  });

  it("protects unrelated drawings and other annotations even at an exact part id", async () => {
    const box = { kind: "rect", id: "why-box", x1: 1, y1: 2, x2: 3, y2: 4, seed: 5 } as const;
    const { run, fail } = harness([box]);
    await run(annotateBoard(highlight({ id: "why-section" }), agentCaller));
    await run(annotateBoard(callout({ id: "why" }), agentCaller));
    expect(await fail(annotateBoard(callout({ id: "why", style: "box" }), agentCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "canvas item why-box already exists outside annotation why",
    });
    expect((await fail(annotateBoard(callout({ id: "why", target: section }), agentCaller)))._tag).toBe(
      "BadRequestError",
    );
    const changed = await run(annotateBoard(highlight({ id: "why" }), agentCaller));
    expect(changed.ink.map((s) => s.id)).toEqual(["why-box", "why-section", "why"]);
    expect(changed.ink[0]).toEqual(box);
  });

  it.each([
    ["an-2-label", "an-3"],
    ["an-3-label", "an-4"],
    ["an-2-label-extra", "an-2"],
  ])("reserves only complete generated names when allocating around %s", async (id, expected) => {
    const { run } = harness([{ id, kind: "text", x: 0, y: 0, size: 16, text: "keep", seed: 1 }]);
    const view = await run(annotateBoard(callout(), agentCaller));
    expect(view.annotation.id).toBe(expected);
    expect(view.ink[0]).toMatchObject({ id, text: "keep" });
  });

  it("recognizes bound parts on older Boards and leaves independent copies alone", async () => {
    const { ink } = await harness().run(
      annotateBoard(callout({ id: "old", style: "box", target: section }), agentCaller),
    );
    expect(withLegacyCallouts(ink)).toBe(ink);
    const legacy = ink.map(({ annotation: _annotation, ...shape }) => shape);
    const copy = { ...ink[1]!, id: "copy" };
    const { run } = harness([...legacy, copy]);
    const around = await run(readAnnotations({ cardId: cid("a") }, readOnly));
    expect(around.shapes.map((s) => s.id)).toEqual(["old-section", "old-box", "old-label", "old-arrow"]);
    const plain = await run(annotateBoard(callout({ id: "old" }), agentCaller));
    expect(plain.ink.map((s) => s.id)).toEqual(["old-label", "old-arrow", "copy"]);
    expect(plain.ink[2]).toEqual(copy);
  });

  it("requires the generated legacy arrow and a bound, unowned holder", async () => {
    const { ink } = await harness().run(annotateBoard(callout({ id: "old", style: "box" }), agentCaller));
    const [box, label, arrow] = ink.map(({ annotation: _annotation, ...s }) => s);
    if (!box || !label || arrow?.kind !== "arrow" || !arrow.startBinding) throw new Error("missing boxed callout");
    const unrelated = [
      { ...arrow, routing: "curved" },
      { ...arrow, strokeStyle: "dotted" },
      { ...arrow, seed: 1 },
      { ...arrow, id: "old-other", seed: shapeSeed("old-other") },
      { ...arrow, startBinding: { ...arrow.startBinding, targetId: "other" } },
    ] as const;
    for (const candidate of unrelated) {
      const shapes = [box, label, candidate];
      expect(withLegacyCallouts(shapes)).toEqual(shapes);
    }
    const mixed = [ink[0]!, label, arrow];
    expect(withLegacyCallouts(mixed)).toEqual(mixed);
  });

  it("only adopts a legacy section when the arrow points to that exact shape", async () => {
    const { ink } = await harness().run(annotateBoard(callout({ id: "old", target: section }), agentCaller));
    const [outline, label, arrow] = ink.map(({ annotation: _annotation, ...s }) => s);
    if (!outline || !label || arrow?.kind !== "arrow" || !arrow.endBinding) throw new Error("missing section callout");
    const other = { ...outline, id: "other", seed: shapeSeed("other") };
    for (const [targetKind, target, cardIds] of [
      ["card", outline, [outline.id]],
      ["shape", other, []],
    ] as const) {
      const endBinding = { ...arrow.endBinding, targetKind, targetId: target.id };
      const parts = withLegacyCallouts([target, label, { ...arrow, endBinding }]);
      expect(parts[0]).toEqual(target);
      expect(parts[1]?.annotation?.cardIds).toEqual(cardIds);
    }
  });

  it("does not claim a legacy callout's unbound namesakes or a redrawn label", async () => {
    const id = "old";
    const { ink } = await harness().run(annotateBoard(callout({ id }), agentCaller));
    const legacy = ink.map(({ annotation: _annotation, ...shape }) => shape);
    const box = { id: "old-box", kind: "rect", seed: 1, x1: 1, y1: 2, x2: 3, y2: 4 } as const;
    const { run } = harness([...legacy, box]);
    expect((await run(readAnnotations({ cardId: cid("a") }, readOnly))).shapes.map((s) => s.id)).toEqual([
      "old-label",
      "old-arrow",
    ]);
    expect((await run(annotateBoard(highlight({ id }), agentCaller))).ink[0]).toEqual(box);
    const { fail } = harness([{ ...legacy[0]!, seed: 1 }, legacy[1]!]);
    expect(await fail(annotateBoard(callout({ id }), agentCaller))).toMatchObject({
      _tag: "BadRequestError",
      issues: [{ path: "id" }],
    });
  });

  it.each(["seed", "kind"])("releases a redrawn shape when its %s changes in a browser edit", async (change) => {
    const { run } = harness();
    const id = "note";
    const view = await run(annotateBoard(callout({ id, style: "box" }), agentCaller));
    const [box, label] = view.ink.map(({ annotation: _annotation, ...shape }) => shape);
    await run(
      setHumanCanvas(
        {
          upsertShapes: [
            { ...box!, opacity: 0.5 },
            change === "seed" ? { ...label!, seed: 99 } : { ...box!, id: label!.id, seed: label!.seed },
          ],
          upsertFrames: [],
          deleteShapeIds: [],
          deleteFrameIds: [],
        },
        humanCaller,
      ),
    );
    const around = await run(readAnnotations({ cardId: cid("a") }, readOnly));
    expect(around.shapes.map((s) => s.id)).toEqual(["note-box", "note-arrow"]);
    const replaced = await run(annotateBoard(highlight({ id }), agentCaller));
    expect(replaced.ink.map((s) => s.id)).toEqual(["note-label", "note"]);
  });

  it("points into a DOM section through a fitted section box", async () => {
    const { run } = harness();
    const view = await run(annotateBoard(callout({ target: section }), agentCaller));
    expect(view.annotation.shapeIds).toEqual(["an-1-section", "an-1-label", "an-1-arrow"]);
    const shapes = byId(view.ink);
    expect(shapes.get("an-1-section")).toMatchObject({
      kind: "rect",
      cardId: "a",
      x1: 0,
      y1: 0,
      x2: 160,
      y2: 48,
      sectionAnchor: {
        selector: "#chart",
        textSnippet: "Revenue",
        offsetX: -8,
        offsetY: -8,
        fallbackDocX: 0,
        fallbackDocY: 0,
        fitPadding: 8,
      },
    });
    expect(shapes.get("an-1-arrow")).toMatchObject({
      x2: 160,
      y2: 24,
      endBinding: { targetKind: "shape", targetId: "an-1-section", anchor: "e" },
    });
  });

  it("404s on missing targets and 403s without write scope", async () => {
    const { fail } = harness();
    expect(await fail(annotateBoard(callout({ target: { kind: "shape", id: "zz" } }), agentCaller))).toMatchObject({
      _tag: "NotFoundError",
      message: "shape zz not found on the board",
    });
    expect(
      await fail(annotateBoard(callout({ target: { ...section, cardId: cid("zz") } }), agentCaller)),
    ).toMatchObject({
      _tag: "NotFoundError",
      message: "card zz not found",
    });
    expect((await fail(annotateBoard(callout(), readOnly)))._tag).toBe("ForbiddenError");
  });
});

describe("control/annotate highlight", () => {
  const both = [onA, { kind: "card", id: "b" }] as const;

  it("encloses every target in a padded rect, or an ellipse with a title above it", async () => {
    const { run } = harness();
    const view = await run(annotateBoard(highlight({ targets: both }), humanCaller));
    expect(view.annotation).toStrictEqual({ id: "an-1", kind: "highlight", shapeIds: ["an-1"], frameIds: [] });
    expect(byId(view.ink).get("an-1")).toMatchObject({ kind: "rect", x1: -16, y1: -16, x2: 1216, y2: 496 });
    const titled = await run(
      annotateBoard(highlight({ id: "hl", shape: "ellipse", padding: 0, title: "Scope" }), humanCaller),
    );
    expect(titled.annotation.shapeIds).toEqual(["hl", "hl-label"]);
    expect(byId(titled.ink).get("hl")).toMatchObject({ kind: "ellipse", x1: 0, y1: 0, x2: 640, y2: 480 });
    expect(byId(titled.ink).get("hl-label")).toMatchObject({ kind: "text", x: 0, y: -8, text: "Scope" });
  });

  it("replaces titled highlights, frames and callouts without deleting frame contents", async () => {
    const { run } = harness();
    const id = "focus";
    await run(annotateBoard(highlight({ id, targets: both, title: "Both" }), agentCaller));
    for (const cardId of [cid("a"), cid("b")]) {
      const view = await run(readAnnotations({ cardId }, readOnly));
      expect(view.shapes.map((s) => s.id)).toEqual(["focus", "focus-label"]);
    }
    const untitled = await run(annotateBoard(highlight({ id, shape: "ellipse" }), agentCaller));
    expect(untitled.ink.map((s) => s.id)).toEqual([id]);
    expect((await run(readAnnotations({ cardId: cid("b") }, readOnly))).shapes).toEqual([]);
    const frame = await run(annotateBoard(highlight({ id, shape: "frame" }), agentCaller));
    expect(frame.ink).toEqual([]);
    await run(
      mutateCanvas(
        {
          patchFrames: [{ id, dx: 5000 }],
          upsertShapes: [{ id: "child", parentId: id, kind: "text", text: "keep", size: 12, x: 0, y: 0 }],
        },
        agentCaller,
      ),
    );
    expect((await run(readAnnotations({ cardId: cid("a") }, readOnly))).frames).toMatchObject([{ id, cardIds: [] }]);
    const result = await run(annotateBoard(callout({ id }), agentCaller));
    expect(result.frames).toEqual([]);
    expect(result.ink.map((s) => s.id)).toEqual(["child", "focus-label", "focus-arrow"]);
    expect(result.ink[0]).not.toHaveProperty("parentId");
  });

  it("can update and target another frame without deleting it or targeting itself", async () => {
    const { run, fail } = harness();
    const target = { kind: "frame", id: "scope" } as const;
    await run(annotateBoard(highlight({ id: target.id, shape: "frame" }), agentCaller));
    const updated = await run(
      annotateBoard(highlight({ id: target.id, shape: "frame", title: "Updated" }), agentCaller),
    );
    expect(updated.frames).toMatchObject([{ id: target.id, name: "Updated" }]);
    const linked = await run(annotateBoard(callout({ id: "note", target }), agentCaller));
    expect(linked.frames).toEqual(updated.frames);
    expect(linked.ink).toMatchObject([
      { annotation: { cardIds: [] } },
      { endBinding: { targetKind: "frame", targetId: target.id } },
    ]);
    expect(await fail(annotateBoard(callout({ id: target.id, target }), agentCaller))).toMatchObject({
      _tag: "NotFoundError",
    });
  });

  it("draws a titled grouping frame", async () => {
    const { run } = harness();
    const view = await run(annotateBoard(highlight({ targets: both, shape: "frame", title: "Pipeline" }), agentCaller));
    expect(view.annotation).toEqual({ id: "an-1", kind: "highlight", shapeIds: [], frameIds: ["an-1"] });
    expect(view.frames).toEqual([
      {
        id: "an-1",
        name: "Pipeline",
        annotation: { id: "an-1", kind: "highlight", partId: "an-1", cardIds: ["a", "b"] },
        x: -16,
        y: -16,
        w: 1232,
        h: 512,
      },
    ]);
    const untitled = await run(annotateBoard(highlight({ id: "g", shape: "frame" }), agentCaller));
    expect(untitled.frames.find((f) => f.id === "g")?.name).toBe("");
  });

  it("fits a lone DOM-section highlight in the browser", async () => {
    const { run } = harness();
    const view = await run(annotateBoard(highlight({ targets: [section], shape: "ellipse", padding: 4 }), agentCaller));
    expect(byId(view.ink).get("an-1")).toMatchObject({
      kind: "ellipse",
      cardId: "a",
      color: AGENT_COLOR,
      sectionAnchor: { selector: "#chart", offsetX: -4, offsetY: -4, fitPadding: 4 },
    });
    const plain = await run(
      annotateBoard(
        highlight({ id: "p", targets: [{ kind: "section", cardId: cid("a"), selector: "h1" }] }),
        agentCaller,
      ),
    );
    const shape = byId(plain.ink).get("p");
    expect(shape).toMatchObject({ kind: "rect", sectionAnchor: { selector: "h1", offsetX: -16, fitPadding: 16 } });
    expect(Object.hasOwn(shape?.sectionAnchor ?? {}, "textSnippet")).toBe(false);
  });

  it("rejects section highlights that are not alone, framed, or titled, and missing targets", async () => {
    const { fail } = harness();
    const cases = [
      [highlight({ targets: [section, onA] }), "targets", "a section highlight takes one target"],
      [highlight({ targets: [onA, section] }), "targets", "a section highlight takes one target"],
      [highlight({ targets: [section], shape: "frame" }), "shape", "a section highlight is a rect or ellipse"],
      [highlight({ targets: [section], title: "x" }), "title", "label a section highlight with a callout, not a title"],
    ] as const;
    for (const [req, path, message] of cases) {
      expect(await fail(annotateBoard(req, agentCaller))).toMatchObject({
        _tag: "BadRequestError",
        message,
        issues: [{ path, message }],
      });
    }
    expect(
      await fail(annotateBoard(highlight({ targets: [{ ...section, cardId: cid("zz") }] }), agentCaller)),
    ).toMatchObject({
      _tag: "NotFoundError",
    });
    expect(await fail(annotateBoard(highlight({ targets: [{ kind: "frame", id: "zz" }] }), agentCaller))).toMatchObject(
      {
        _tag: "NotFoundError",
        message: "frame zz not found on the board",
      },
    );
  });
});
