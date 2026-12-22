/**
 * Models a human dragging card `a` while an agent moves card `b` and adds card `c` (`commitMoveGesture` in
 * `web/src/hooks/gestureFinish.ts`, `commitBoard` and `syncFrames` in `web/src/useBoardState.ts`). On release, the
 * gesture moves `a` on the Board as it is then, so it keeps what Board reads brought in since the pickup. Picking up,
 * each remote change and dropping each run without yielding, so each is one step. `moveCards`, `commitHistory`, `rebaseHistory` and
 * `changedFrames` are the real functions. The drop PATCHes every card `changedFrames` reports.
 *
 * Left out: snapping, bindings, and network order, because the PATCH lands in the same step. Resize, erase, edge bend,
 * frame moves and Tidy tree also finish on the current Board. Canvas and notes follow the cards.
 */
import { commitHistory, createHistory, type History, rebaseHistory } from "../web/src/engine/boardHistory.reference.ts";
import { changedFrames, moveCards } from "../web/src/engine/interaction.ts";
import type { Board, Card } from "../web/src/types.ts";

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
let dragging = false;
let dropped = false;
let agentMoved = false;
let agentAdded = false;
let serverB = 20;

const xOf = (id: "a" | "b" | "c") => history.present.cards.find((entry) => entry.id === id)?.frame.x;

export const pickUp = () => {
  if (dragging || dropped) return;
  dragging = true;
};

export const agentMovesB = () => {
  if (agentMoved) return;
  agentMoved = true;
  serverB = 90;
  history = rebaseHistory(history, (board) => ({
    ...board,
    cards: board.cards.map((entry) => (entry.id === "b" ? card("b", 90, 1) : entry)),
  }));
};

export const agentAddsC = () => {
  if (agentAdded) return;
  agentAdded = true;
  history = rebaseHistory(history, (board) => ({ ...board, cards: [...board.cards, card("c", 40, 2)] }));
};

export const drop = () => {
  if (!dragging) return;
  const before = history.present;
  history = commitHistory(history, moveCards(before, new Set(["a"]), 5, 0));
  for (const change of changedFrames(before, history.present)) {
    if (change.card.id === "b" && change.geomChanged) serverB = change.card.frame.x;
  }
  dragging = false;
  dropped = true;
};

export const dropMovesTheCard = () => !dropped || xOf("a") === 5;

export const agentMoveIsKept = () => !agentMoved || serverB === 90;

export const agentCardStaysVisible = () => !agentAdded || xOf("c") === 40;
