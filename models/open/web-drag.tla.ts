/**
 * Models a human dragging card `a` while an agent moves card `b` and adds card `c` (`commitMoveGesture` in
 * `web/src/hooks/gestureFinish.ts`, `commitBoard` and `syncFrames` in `web/src/useBoardState.ts`). The gesture keeps
 * the whole Board from its first move and commits that Board, with `a` moved, on release. Board reads in between
 * update the live Board only. Picking up, each remote change and dropping each run without yielding, so each is one
 * step. `moveCards`, `commit`, `rebase` and `changedFrames` are the real functions. The drop PATCHes every card
 * `changedFrames` reports.
 *
 * Left out: snapping, bindings, and network order, because the PATCH lands in the same step. Resize, erase, edge bend,
 * frame moves and Tidy tree start from a saved Board the same way. Canvas and notes follow the cards.
 */
import {
  changedFrames,
  commit,
  createHistory,
  moveCards,
  rebase,
  type History,
} from "../../web/src/engine/interaction.ts";
import type { Board, Card } from "../../web/src/types.ts";

const card = (id: "a" | "b" | "c", x: number, order: number): Card => ({
  id,
  kind: "md",
  title: id,
  rev: 1,
  order,
  frame: { x, y: 0, w: 10, h: 10 },
});

const start: Board = { cards: [card("a", 0, 0), card("b", 20, 1)], frames: [], edges: [], marks: [], ink: [], seq: 1 };

let history: History<Board> = createHistory(start);
let dragBase: Board | null = null;
let dropped = false;
let agentMoved = false;
let agentAdded = false;
let serverB = 20;

const xOf = (id: "a" | "b" | "c") => history.present.cards.find((entry) => entry.id === id)?.frame.x;

export const pickUp = () => {
  if (dragBase !== null || dropped) return;
  dragBase = history.present;
};

export const agentMovesB = () => {
  if (agentMoved) return;
  agentMoved = true;
  serverB = 90;
  history = rebase(history, (board) => ({
    ...board,
    cards: board.cards.map((entry) => (entry.id === "b" ? card("b", 90, 1) : entry)),
  }));
};

export const agentAddsC = () => {
  if (agentAdded) return;
  agentAdded = true;
  history = rebase(history, (board) => ({ ...board, cards: [...board.cards, card("c", 40, 2)] }));
};

export const drop = () => {
  if (dragBase === null) return;
  const before = history.present;
  history = commit(history, moveCards(dragBase, new Set(["a"]), 5, 0));
  for (const change of changedFrames(before, history.present)) {
    if (change.card.id === "b" && change.geomChanged) serverB = change.card.frame.x;
  }
  dragBase = null;
  dropped = true;
};

export const dropMovesTheCard = () => !dropped || xOf("a") === 5;

export const agentMoveIsKept = () => !agentMoved || serverB === 90;

export const agentCardStaysVisible = () => !agentAdded || xOf("c") === 40;
