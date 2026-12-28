// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import type { Board, Card } from "../types";
import type { BoardStateHandle } from "./boardStateHandle";
import type { SelectionPicks } from "./selectionSnapshot";
import { useSelectionEdits, type SelectionEdits } from "./useSelectionEdits";

const card = (id: string, x: number): Card => ({ id, title: id, kind: "html", rev: 1, order: 0, frame: { x, y: 0, w: 100, h: 100 } });

it("aligns and spaces out the selected Cards", async () => {
  let board: Board = { cards: [card("a", 0), card("b", 150), card("c", 500)], frames: [], edges: [], marks: [], ink: [], seq: 1 };
  const stateRef = { current: { present: () => board, commitBoard: (next: Board) => { board = next; } } as unknown as BoardStateHandle };
  const selectionRef = { current: { selection: new Set(["a", "b", "c"]), inkSelection: new Set() } as unknown as SelectionPicks };
  let edits: SelectionEdits | undefined;
  const Probe = () => {
    edits = useSelectionEdits(stateRef, selectionRef, vi.fn());
    return null;
  };
  const root = createRoot(document.createElement("div"));
  flushSync(() => root.render(createElement(Probe)));
  const lefts = () => board.cards.map(({ frame }) => frame.x);

  await edits!.onDistribute("horizontal");
  expect(lefts()).toEqual([0, 250, 500]);
  await edits!.onAlign("left");
  expect(lefts()).toEqual([0, 0, 0]);
  root.unmount();
});
