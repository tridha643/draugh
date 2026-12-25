// why: a write can land after its reply is lost or the watcher restarts, so checking, landing and a late landing are separate steps. A new check may drop a write that was never sent. `other` is a body somebody else wrote. Not checked: uploads, a second watcher, a lost state file, and a Card deleted or reverted before its write is confirmed.
import { decideDesignWrite } from "../src/domain/design-sync.ts";

type Body = null | "a" | "b" | "c" | "other";
type Write = { body: Body; base: number };

let file: "a" | "b" | "c" = "a";
let card = { body: null as Body, version: 0 };
let published: Body[] = [null];
let sending: Write | null = null;
let late: Write | null = null;
let repliesLost = 0;
let othersWrote = false;

export const saveFile = () => {
  file = file === "a" ? "b" : "c";
};

/** @fair */
export const checkCard = () => {
  const decision = decideDesignWrite(published, card.body, file);
  if (decision === "refuse") return;
  if (decision === "skip") {
    published = [file];
    return;
  }
  published = [...published.filter((body) => body !== file), file];
  sending = { body: file, base: card.version };
};

/** @fair */
export const writeReturns = () => {
  if (sending === null) return;
  const { body, base } = sending;
  sending = null;
  if (base !== card.version) return;
  card = { body, version: card.version + 1 };
  published = [body];
};

export const replyIsLost = () => {
  if (repliesLost === 2) return;
  repliesLost += 1;
  late = sending;
  sending = null;
};

export const lateWriteLands = () => {
  if (late === null) return;
  const { body, base } = late;
  late = null;
  if (base !== card.version) return;
  card = { body, version: card.version + 1 };
};

export const someoneElseWrites = () => {
  if (othersWrote) return;
  othersWrote = true;
  card = { body: "other", version: card.version + 1 };
};

// The three ordered saves and one competing write can each land at most once.
export const noDuplicateRevisions = () => card.version <= 4;
export const boundedLoss = () => repliesLost <= 2;

export const otherPeoplesCardIsKept = () => !othersWrote || card.body === "other";

/** @alwaysEventually */
export const fileReachesCard = () => othersWrote || card.body === file;
