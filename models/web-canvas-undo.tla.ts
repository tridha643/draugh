/**
 * One local shape and one remote shape, after each save settles (see web-canvas-saves for in-flight writes).
 * Model each id as absent, original or revised. Replay the real history operations and check every position
 * against a local-only history. Remote edits of a shared id must win even across undo and redo.
 */
import { commitHistory, createHistory, rebaseHistory, redoHistory, undoHistory } from "../web/src/engine/boardHistory.reference.ts";

type Canvas = { mine: number; theirs: number; shared: number };
let history = createHistory<Canvas>({ mine: 0, theirs: 0, shared: 1 });
let local = createHistory(0);
let remote = 0;
let replaced = false;
let edits = 0;

export const drawOrErase = () => {
  if (edits === 3) return;
  edits++;
  const mine = history.present.mine === 0 ? 1 : 0;
  history = commitHistory(history, { ...history.present, mine });
  local = commitHistory(local, mine);
};

export const undoLocal = () => {
  history = undoHistory(history);
  local = undoHistory(local);
};

export const redoLocal = () => {
  history = redoHistory(history);
  local = redoHistory(local);
};

export const agentEdits = () => {
  if (remote === 3) return;
  remote++;
  const next = { ...history.present, theirs: remote === 3 ? 0 : remote };
  history = rebaseHistory(history, (s) => ({ ...s, theirs: next.theirs }));
};

export const agentReplacesShared = () => {
  if (replaced) return;
  replaced = true;
  history = rebaseHistory(history, (s) => ({ ...s, shared: 2 }));
};

export const undoKeepsRemote = () => history.present.theirs === (remote === 3 ? 0 : remote);
export const sharedStaysRevised = () => !replaced || history.present.shared === 2;
export const localHistorySurvives = () => history.present.mine === local.present;
