/**
 * Models one browser and the server sharing one card (`web/src/useBoardState.ts`, `web/src/engine/server-sync/boardMerge.ts`).
 * Board events carry no card body, so most make the browser read the whole board (`refreshRemote`). A read is two
 * steps, because the server takes its snapshot and the reply lands later. Reads are single-flight, and one more
 * runs if an event arrived meanwhile. A read waits for the browser's own card writes, and runs again when a card write
 * or a newer event overtook it. `card.deleted` applies without a read. A move is a local commit, then a PATCH that
 * lands later. `rebaseHistory`, `commitHistory` and `undoHistory` run the real code on the card's position, or `null` once it is gone.
 *
 * Left out: the merge of other fields, failed requests, notes, canvas saves, and drags (see the other `web-*` models).
 */
import { commitHistory, createHistory, type History, rebaseHistory, undoHistory } from "../web/src/engine/boardHistory.reference.ts";

type Position = 0 | 100 | null;
type BoardEvent = { seq: number; type: "changed" | "deleted" };
type Snapshot = { seq: number; card: { x: Position }; note: boolean };

let server: Snapshot = { seq: 1, card: { x: 0 }, note: false };
let events: BoardEvent[] = [];
let history: History<{ x: Position }> = createHistory({ x: 0 });
let localNote = false;
let localSeq = 1;
let patch: "unsent" | "sent" | "landed" = "unsent";
let read: { snapshot: Snapshot; localSeq: number; patch: "unsent" | "landed" } | null = null;
let readWanted = false;

const publish = (type: BoardEvent["type"]) => {
  events = [...events, { seq: server.seq, type }];
};

const settled = () => events.length === 0 && read === null && !readWanted && patch !== "sent";

export const agentWrites = () => {
  if (server.note) return;
  server = { ...server, seq: server.seq + 1, note: true };
  publish("changed");
};

export const agentDeletesCard = () => {
  if (server.card.x === null) return;
  server = { ...server, seq: server.seq + 1, card: { x: null } };
  publish("deleted");
};

export const humanMoves = () => {
  if (patch !== "unsent" || history.present.x === null) return;
  history = commitHistory(history, { x: 100 });
  patch = "sent";
};

export const moveLands = () => {
  if (patch !== "sent") return;
  patch = "landed";
  if (server.card.x === null) return;
  server = { ...server, seq: server.seq + 1, card: { x: 100 } };
  publish("changed");
};

export const eventArrives = () => {
  const event = events[0];
  if (event === undefined) return;
  events = events.slice(1);
  if (event.seq <= localSeq) return;
  if (event.type === "changed") {
    readWanted = true;
    return;
  }
  localSeq = event.seq;
  history = rebaseHistory(history, (card) => (card.x === null ? card : { x: null }));
};

export const readStarts = () => {
  if (!readWanted || read !== null || patch === "sent") return;
  readWanted = false;
  read = { snapshot: server, localSeq, patch };
};

export const readLands = () => {
  if (read === null) return;
  const { snapshot } = read;
  const overtaken = patch !== read.patch || (localSeq !== read.localSeq && snapshot.seq < localSeq);
  read = null;
  if (overtaken) {
    readWanted = true;
    return;
  }
  // `keepPositions`: an unchanged position leaves every undo step alone.
  if (snapshot.card.x !== history.present.x) history = rebaseHistory(history, () => ({ x: snapshot.card.x }));
  localNote = snapshot.note;
  localSeq = Math.max(localSeq, snapshot.seq);
};

export const deletedCardStaysGone = () => !settled() || server.card.x !== null || history.present.x === null;

export const browserCatchesUp = () => !settled() || (history.present.x === server.card.x && localNote === server.note);

export const ownMoveNeverJumpsBack = () => patch === "unsent" || history.present.x !== 0;

export const ownMoveCanBeUndone = () =>
  !settled() || patch !== "landed" || server.card.x === null || undoHistory(history).present.x === 0;
