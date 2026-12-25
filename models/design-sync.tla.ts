// why: a write can land after its reply is lost or the sync restarts, so checking, landing and a late landing are separate steps. `late` holds requests that may still reach the Board, or never do. A Board knows the writes that landed until it forgets them, and no request takes that long to arrive. `other` is a body or kind that a person chose. Not checked: uploads, a new token, a rejected write, a restored Board, a lost state file, and a second sync, which `design-sync-lock` covers.
import { decideDesignWrite, isReplayKept, ownVersions, writeToReplay } from "../src/domain/design-sync.ts";

type Write = { key: number; base: null | number; body: string; seq: number };

let file = "a";
let saves = 0;
let card = null as null | { base: number; body: string };
let revisions = 0;
let versions: (null | string)[] = [null];
let sent = null as null | Write;
let sending = null as null | Write;
let late: Write[] = [];
let landed: number[] = [];
let keys = 0;
let repliesLost = 0;
let person = "waits";
let seq = 0;
let isSynced = false;

export const saveFile = (next: "a" | "c") => {
  if (saves === 2) return;
  saves += 1;
  file = saves === 1 ? "b" : next;
  isSynced = false;
};

/** @fair */
export const checkCard = () => {
  if (sending !== null) return;
  const replay = writeToReplay(sent, card, file);
  if (replay !== null) {
    if (replay.base === null && !isReplayKept(replay.seq, seq)) return;
    sending = replay;
    return;
  }
  const decision = decideDesignWrite({ versions, sent }, card, file);
  if (decision === "refuse") return;
  if (decision === "skip") {
    versions = [file];
    sent = null;
    isSynced = true;
    return;
  }
  versions = [...ownVersions({ versions, sent }, card)];
  keys += 1;
  sent = { key: keys, base: card === null ? null : card.base, body: file, seq };
  sending = sent;
};

const canLand = (write: Write) => !landed.includes(write.key) && write.base === (card === null ? null : card.base);

/** @fair */
export const writeReturns = () => {
  if (sending === null) return;
  const write = sending;
  sending = null;
  if (canLand(write)) {
    revisions += 1;
    card = { base: revisions, body: write.body };
    landed = [...landed, write.key];
  }
  if (!landed.includes(write.key)) return;
  versions = [write.body];
  sent = null;
};

export const replyIsLost = () => {
  if (repliesLost === 2 || sending === null) return;
  repliesLost += 1;
  late = [...late, sending];
  sending = null;
};

export const lateWriteLands = (index: 0 | 1) => {
  const write = late[index];
  if (write === undefined) return;
  late = late.filter((other) => other !== write);
  if (!canLand(write)) return;
  revisions += 1;
  card = { base: revisions, body: write.body };
  landed = [...landed, write.key];
};

export const personWrites = () => {
  if (person !== "waits") return;
  person = "writes";
  revisions += 1;
  card = { base: revisions, body: "other" };
};

export const personDeletes = () => {
  if (person !== "waits" || card === null) return;
  person = "deletes";
  card = null;
};

export const boardForgets = () => {
  if (seq !== 0 || sending !== null) return;
  seq = 1000;
  late = [];
  landed = [];
};

export const noDuplicateRevisions = () => revisions <= 1 + saves + repliesLost + (person === "writes" ? 1 : 0);
export const noDuplicateWrites = () => keys <= 1 + saves + repliesLost;
export const boundedLoss = () => repliesLost <= 2;
export const boundedSaves = () => saves <= 2;

export const personIsObeyed = () =>
  person === "waits" || (person === "writes" ? card !== null && card.body === "other" : card === null);

export const syncedMeansSynced = () => !isSynced || person !== "waits" || (card !== null && card.body === file);

/** @alwaysEventually */
export const syncSucceeds = () => person !== "waits" || (seq !== 0 && sent !== null && sent.base === null) || isSynced;
