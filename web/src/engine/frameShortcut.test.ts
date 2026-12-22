import { expect, it } from "vitest";
import type { Board, CanvasFrame, InkShape } from "../types";
import { moveToFrame, shortcutFrames } from "./frameShortcut";
import { commitHistory, createHistory, redoHistory, undoHistory } from "./boardHistory.reference";
import { boundsEnclose } from "./planeGeometry";

const target: CanvasFrame = { id: "f", name: "Archive", x: 8000, y: -2000, w: 500, h: 300 };
const box: InkShape = { id: "box", seed: 1, kind: "rect", x1: 150, y1: 0, x2: 200, y2: 50 };
const arrow: InkShape = {
  id: "link",
  seed: 2,
  kind: "arrow",
  x1: 100,
  y1: 25,
  x2: 150,
  y2: 25,
  startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
  endBinding: { targetKind: "shape", targetId: "box", anchor: "w" },
};
const board: Board = {
  seq: 1,
  frames: [target],
  edges: [],
  marks: [],
  cards: [{ id: "a", kind: "md", title: "A", rev: 1, order: 0, frame: { x: 0, y: 0, w: 100, h: 50 } }],
  ink: [box, arrow, { ...box, id: "highlight", cardId: "a", x1: 10, x2: 20 }],
};
const drop = (base: Board, cards: string[], shapes: string[]) =>
  moveToFrame(base, target.id, new Set(cards), new Set(shapes), new Map()).board;

it("moves a mixed selection by one offset with its card ink and bound arrow in one undo step", () => {
  const moved = drop(board, ["a"], ["box", "link"]);
  const card = moved.cards[0]!.frame;
  expect(boundsEnclose(target, card)).toBe(true);
  expect(moved.ink[0]).toMatchObject({ parentId: "f", x1: card.x + 150, y1: card.y });
  expect(moved.ink[1]).toMatchObject({
    ...arrow,
    parentId: "f",
    x1: card.x + 100,
    y1: card.y + 25,
    x2: card.x + 150,
    y2: card.y + 25,
  });
  expect(moved.ink[2]).toMatchObject({ cardId: "a", x1: card.x + 10, y1: card.y });
  const history = commitHistory(createHistory(board), moved);
  expect(undoHistory(history).present).toBe(board);
  expect(redoHistory(undoHistory(history)).present).toBe(moved);
});

it("keeps a follower attached across frames without clipping it to its old frame", () => {
  const source = { ...target, id: "source", x: 0, y: 0 };
  const moved = drop({ ...board, frames: [source, target], ink: [box, { ...arrow, parentId: source.id }] }, ["a"], []);
  const card = moved.cards[0]!.frame;
  expect(moved.ink[1]).toMatchObject({ ...arrow, x1: card.x + 100, y1: card.y + 25 });
  expect(moved.ink[1]?.parentId).toBeUndefined();
});

it("finds another slot for repeated drops and respects an unclipped child inside a clipping parent", () => {
  const parent = { ...target, id: "parent", x: 7900, w: 320 };
  const child = { ...target, clip: false, parentId: parent.id, w: 200 };
  const first = drop({ ...board, frames: [parent, child] }, ["a"], []);
  const next = drop(first, [], ["box"]);
  expect(boundsEnclose(child, first.cards[0]!.frame)).toBe(true);
  const moved = next.ink[0]!;
  expect(moved.parentId).toBe(child.id);
  if (!("x1" in moved)) throw new Error("Expected a box");
  expect(moved.x1).toBeGreaterThanOrEqual(first.cards[0]!.frame.x + 100);
  expect(moved.x2).toBeLessThanOrEqual(child.x + child.w);
});

it("ignores unnamed, locked and deleted destinations and never partially drops a selection", () => {
  const parent = { ...target, id: "outer", locked: true };
  const frames = [parent, { ...target, parentId: parent.id }, { ...target, id: "blank", name: " " }];
  expect(shortcutFrames(frames)).toEqual([]);
  for (const current of [frames, [], [{ ...target, w: 180 }]]) {
    const base = { ...board, frames: current };
    expect(drop(base, ["a"], ["box"])).toBe(base);
  }
  expect(drop(board, ["a"], ["missing"])).toBe(board);
});
