// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SelectionToolbar } from "../components/SelectionToolbar";
import { FrameLayer } from "../components/FrameLayer";
import { InkLayer } from "../primitives/InkLayer";
import type { Board, CanvasFrame, InkShape } from "../types";
import { addFrame, deleteFrame, itemsInFrame, frameEdgeAt, moveFrame, renameFrame } from "./canvasFrames";
import { bucketFill } from "./bucketFill";
import { deleteInk, eraseAt } from "./eraseInk";
import { duplicateInkShapes } from "./translateSelection";
import { targetLookup } from "./noteTargetBounds";
import { changeStructure, frameDescendants, editableInk, expandGroups, frameIndex, inkParent, parentAt, relinkCopies } from "./structure";
import { isInsideBox } from "./planeGeometry";

const outer: CanvasFrame = { id: "outer", name: "Outer", x: 10, y: 0, w: 100, h: 80 };
const inner: CanvasFrame = { id: "inner", name: "Inner", x: 80, y: 10, w: 80, h: 80, parentId: "outer" };
const item: InkShape = {
  id: "a",
  seed: 1,
  kind: "rect",
  x1: 90,
  y1: 20,
  x2: 165,
  y2: 60,
  strokeStyle: "smooth",
  fillStyle: "solid",
  parentId: "inner",
};
const peer: InkShape = { ...item, id: "b", x1: 230, x2: 250, parentId: undefined };
const board: Board = { cards: [], frames: [inner, outer], marks: [], edges: [], ink: [item, peer], seq: 1 };
const a = new Set(["a"]);
const pair = new Set(["a", "b"]);
const fresh = () => "group";

it("selects, locks, unlocks and ungroups the whole ink group", () => {
  const grouped = changeStructure(board, pair, null, "group", fresh);
  expect(expandGroups(grouped.ink, a)).toEqual(pair);
  expect(deleteInk(grouped, a).ink).toEqual([]);
  const locked = changeStructure(grouped, a, null, "lock", fresh);
  expect(locked.ink.every((s) => s.locked)).toBe(true);
  expect(deleteInk(locked, a)).toBe(locked);
  expect(bucketFill(locked, { x: 97, y: 40 })).toBe(locked);
  expect(eraseAt(locked, { x: 97, y: 40 }, 2)).toBe(locked);
  expect(changeStructure(locked, a, null, "ungroup", fresh)).toBe(locked);
  const unlocked = changeStructure(locked, a, null, "lock", fresh);
  expect(editableInk(unlocked, a)).toEqual(pair);
  expect(expandGroups(changeStructure(unlocked, a, null, "ungroup", fresh).ink, a)).toEqual(a);
});

it("computes ancestor clipping in either paint order and renders the intersection in world coordinates", () => {
  const clip = frameIndex(board.frames).get("inner")?.clip;
  expect(clip).toEqual({ x: 80, y: 10, w: 30, h: 70 });
  expect(isInsideBox(clip, { x: 115, y: 25 })).toBe(false);
  expect(bucketFill(board, { x: 140, y: 45 })).toBe(board);
  expect(bucketFill(board, { x: 96, y: 45 })).not.toBe(board);
  expect(eraseAt(board, { x: 140, y: 45 }, 2)).toBe(board);
  expect(frameEdgeAt(board.frames, { x: 160, y: 67 }, 1)).toBeNull();
  const svg = renderToStaticMarkup(
    createElement(InkLayer, { ink: board.ink, marks: [], targets: targetLookup(board), frames: board.frames }),
  );
  expect(svg).toContain('data-frame-clip="inner" x="80" y="10" width="30" height="70"');
  expect(svg.match(/clip-path=/g)).toHaveLength(1);
  const frame = renderToStaticMarkup(
    createElement(FrameLayer, { frames: board.frames, selected: null, editing: null, z: 1, onRename: () => {} }),
  );
  expect(frame).toContain("clip-path:inset(-10px 50px 10px -70px)");
  const unclip = changeStructure(board, a, "inner", "clip", fresh);
  expect(frameIndex(unclip.frames).get("inner")?.clip).toBe(outer);
  const free = changeStructure(unclip, a, "outer", "clip", fresh);
  expect(frameIndex(free.frames).get("inner")?.clip).toBeUndefined();
});

it("moves every descendant, including clipped shapes outside the parent, and promotes children on delete", () => {
  expect(itemsInFrame(board, outer).ink).toEqual(["a"]);
  const moved = moveFrame(board, outer.id, 300, 100);
  expect(moved.frames[0]).toMatchObject({ x: 380, y: 110, parentId: "outer" });
  expect(moved.ink[0]).toMatchObject({ x1: 390, y1: 120, parentId: "inner" });
  expect(moved.ink[1]).toBe(peer);
  expect(deleteFrame(moved, inner.id).ink[0]?.parentId).toBe("outer");
  expect(deleteFrame(moved, outer.id).frames[0]?.parentId).toBeUndefined();
  const detached = moveFrame(board, inner.id, 300, 0);
  expect(detached.frames[0]?.parentId).toBeUndefined();
  expect(detached.frames[1]).toBe(outer);
  expect(detached.ink[0]).toMatchObject({ x1: 390, parentId: "inner" });
});

it("chooses the deepest visible unlocked frame and never parents to a descendant", () => {
  expect(parentAt(board.frames, { x: 85, y: 25 })).toBe("inner");
  expect(parentAt(board.frames, { x: 135, y: 25 })).toBeUndefined();
  const next = addFrame(board, "nested", { x: 83, y: 21, w: 12, h: 8 });
  expect(next.frames.at(-1)?.parentId).toBe("inner");
  expect(frameDescendants(next.frames, "outer")).toEqual(new Set(["inner", "outer", "nested"]));
  const locked = changeStructure(next, a, "outer", "lock", fresh);
  expect(parentAt(locked.frames, { x: 85, y: 25 })).toBeUndefined();
  expect(moveFrame(locked, "inner", 5, 5)).toBe(locked);
  expect(renameFrame(locked, "inner", "New")).toBe(locked);
  expect(deleteFrame(locked, "inner")).toBe(locked);
  expect(deleteInk(locked, a)).toBe(locked);
  expect(editableInk(locked, pair)).toEqual(new Set(["b"]));
  const cycle = [{ ...outer, parentId: inner.id }, inner];
  expect(frameIndex(cycle).size).toBe(2);
  expect(frameDescendants(cycle, inner.id).size).toBe(2);
});

it("parents enclosed frame children without cropping connectors that cross the boundary", () => {
  const wrapped = addFrame(board, "wrap", { x: 0, y: -5, w: 260, h: 125 });
  expect(wrapped.frames.map((f) => f.parentId)).toEqual(["outer", "wrap", undefined]);
  expect(wrapped.ink.map((s) => s.parentId)).toEqual(["inner", "wrap"]);
  const connector = { ...item, kind: "arrow" as const, x1: 20, y1: 10, x2: 116, y2: 65 };
  expect(inkParent(board.frames, connector)).toBeUndefined();
  expect(inkParent(board.frames, { ...connector, x2: 65 })).toBe("outer");
});

it("duplicates an ink group with independent bindings, preserving outside targets", () => {
  const ink: InkShape[] = [
    { ...item, groupId: "g" },
    {
      ...peer,
      kind: "arrow",
      groupId: "g",
      startBinding: { targetKind: "shape", targetId: item.id, anchor: "n" },
      endBinding: { targetKind: "frame", targetId: outer.id, anchor: "s" },
    },
  ];
  let n = 0;
  const copies = duplicateInkShapes(
    ink,
    pair,
    16,
    () => "copy" + ++n,
    () => 1,
  );
  const next = relinkCopies(copies.shapes, pair, copies.newIds, fresh);
  expect(next.slice(0, 2)).toEqual(ink);
  expect(expandGroups(next, new Set(["copy1"]))).toEqual(new Set(["copy1", "copy2"]));
  expect(next[3]).toMatchObject({
    groupId: "group",
    startBinding: { targetId: "copy1" },
    endBinding: { targetId: "outer" },
  });
});

it("limits structure controls to the current selection", () => {
  const toolbar = (props: Partial<React.ComponentProps<typeof SelectionToolbar>>) =>
    renderToStaticMarkup(
      createElement(SelectionToolbar, {
        anchor: outer,
        cardCount: 0,
        shapes: [item, peer],
        onStructure: () => {},
        onDelete: () => {},
        ...props,
      }),
    );
  expect(toolbar({})).toContain('aria-label="Group"');
  expect(toolbar({ grouped: true })).toContain('aria-label="Ungroup"');
  const locked = toolbar({ locked: true });
  expect(locked).toContain('aria-label="Unlock"');
  expect(locked).not.toContain('aria-label="Delete"');
  const frame = toolbar({ shapes: [], frame: true, clip: true });
  expect(frame).toContain('aria-label="Clip frame contents"');
  expect(frame).not.toContain('aria-label="Group"');
});

it("erases only the visible portion of a swipe across nested frame boundaries", () => {
  const from = { x: 190, y: 25 };
  const to = { x: 50, y: 25 };
  expect(eraseAt(board, to, 0, { from }).ink.map((s) => s.id)).toEqual(["b"]);
  const hidden = { ...board, ink: [{ ...item, x1: 125, x2: 175 }] };
  expect(eraseAt(hidden, { x: 99, y: 25 }, 0, { from }).ink.map((s) => s.id)).toEqual(["a"]);
});
