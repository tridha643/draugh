// why: picking up, each remote change and dropping all run without yielding, so each is one step. Not checked: snapping, bindings and network order.
import { commitHistory, createHistory, type History, rebaseHistory } from "../web/src/engine/boardHistory.reference.ts";
import { bringToFront, changedFrames, moveCards } from "../web/src/engine/cardMoves.ts";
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
  const carried = new Set(["a"]);
  history = commitHistory(history, moveCards(bringToFront(before, carried), carried, 5, 0));
  for (const change of changedFrames(before, history.present)) {
    if (change.card.id === "b" && change.geomChanged) serverB = change.card.frame.x;
  }
  dragging = false;
  dropped = true;
};

export const dropMovesTheCard = () => !dropped || xOf("a") === 5;

export const agentMoveIsKept = () => !agentMoved || serverB === 90;

export const agentCardStaysVisible = () => !agentAdded || xOf("c") === 40;
