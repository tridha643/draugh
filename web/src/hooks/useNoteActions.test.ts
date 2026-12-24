// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import type { Board } from "../types";
import type { BoardStateHandle } from "./boardStateHandle";
import { useNoteActions, type NoteActionsController, type UseNoteActionsOptions } from "./useNoteActions";

it("keeps the typed text before it sends, and only sends when asked", () => {
  let board: Board = {
    cards: [], frames: [], ink: [], edges: [], seq: 1,
    marks: [{ id: "m1", label: "#m1", cardId: null, status: "open", note: { text: "old", dx: 0, dy: 0 } }],
  };
  const sent: (string | undefined)[] = [];
  const stateRef = {
    current: {
      client: { online: true, board: "b" },
      present: () => board,
      commitBoard: (next: Board) => { board = next; },
      endNoteEdit: vi.fn(),
      submitFeedback: async () => {
        sent.push(board.marks[0]?.note?.text);
        return null;
      },
    } as unknown as BoardStateHandle,
  };
  let actions: NoteActionsController | undefined;
  const options = {
    board, stateRef, worldRef: { current: null }, cameraRef: { current: { x: 0, y: 0, z: 1 } },
    selectionState: { setFocusMark: vi.fn(), selectionRef: { current: { selectedNotes: new Set() } } },
    afterCreate: () => true, showToast: vi.fn(),
  } as unknown as UseNoteActionsOptions;
  const Probe = () => {
    actions = useNoteActions(options);
    return null;
  };
  const root = createRoot(document.createElement("div"));
  flushSync(() => root.render(createElement(Probe)));

  actions!.onNoteCommit("m1", "saved", "save", true);
  expect(sent).toEqual([]);
  actions!.onNoteCommit("m1", "sent", "send", true);
  expect(sent).toEqual(["sent"]);
  root.unmount();
});
