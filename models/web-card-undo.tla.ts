/**
 * Models the undo window after a human deletes card `a` (`deleteCardsLater`, `restoreCards` and `flushCardDeletes`
 * in `web/src/useBoardState.ts`). The delete waits for the toast, so an agent can revise or delete the same card
 * meanwhile. `stashCards`, `hideStash` and `restoreStash` are the real functions. A remote change is one step here,
 * because `applyRemote` hides the stash from every Board read and event. Undo shows the hidden copy at once, then reads
 * the Board again.
 *
 * Left out: undo history, notes and arrows on the card, and the DELETE request in flight. Slow Board reads are in
 * `web-board-reads.tla.ts`.
 */
import { hideStash, restoreStash, stashCards, type CardStash } from "../web/src/engine/cardStash.ts";
import type { Board, Card } from "../web/src/types.ts";

const card = (id: "a" | "b", rev: number): Card => ({
  id,
  kind: "md",
  title: id,
  rev,
  order: 0,
  frame: { x: 0, y: 0, w: 10, h: 10 },
});
const board = (cards: readonly Card[]): Board => ({ cards, frames: [], edges: [], marks: [], ink: [], seq: 1 });

let server: Board = board([card("a", 1), card("b", 1)]);
let local: Board = server;
let stash: CardStash | null = null;
let deleted = false;
let restored = false;
/** The read after an undo has not landed yet. */
let reading = false;

const find = (from: Board) => from.cards.find((entry) => entry.id === "a");

const agentSaves = (next: Board) => {
  server = next;
  local = hideStash(next, stash);
};

export const humanDeletes = () => {
  if (deleted) return;
  deleted = true;
  stash = stashCards(local, new Set(["a"]));
  local = hideStash(local, stash);
};

export const humanUndoes = () => {
  if (stash === null) return;
  local = restoreStash(local, stash);
  stash = null;
  restored = true;
  reading = true;
};

export const readLands = () => {
  if (!reading) return;
  reading = false;
  local = hideStash(server, stash);
};

export const toastExpires = () => {
  if (stash === null) return;
  stash = null;
  server = board(server.cards.filter((entry) => entry.id !== "a"));
};

export const agentRevises = () => {
  if (find(server)?.rev !== 1) return;
  agentSaves(board([card("a", 2), card("b", 1)]));
};

export const agentDeletes = () => {
  if (find(server) === undefined) return;
  agentSaves(board([card("b", 1)]));
};

export const deletedCardStaysHidden = () => !deleted || restored || find(local) === undefined;

export const undoBringsTheCardBack = () => !restored || find(server) === undefined || find(local) !== undefined;

export const undoDoesNotReviveADeletedCard = () =>
  !restored || reading || find(server) !== undefined || find(local) === undefined;

export const undoShowsTheNewestRevision = () =>
  !restored || reading || find(server) === undefined || find(local) === undefined || find(local)?.rev === find(server)?.rev;
