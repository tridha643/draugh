// why: each sync reads the records once, when it opens them, so it may only do that while no other sync has them open. The Board steps are atomic here because `design-sync` covers lost replies.
import { decideDesignWrite } from "../src/domain/design-sync.ts";

type Sync = "watch" | "once";

let file = "a";
let card = null as null | { base: number; body: string };
let revisions = 0;
let saved: (null | string)[] = [null];
let memory: Record<Sync, null | (null | string)[]> = { watch: null, once: null };
let holder = null as null | Sync;
let runs = 0;
let wasDeleted = false;

export const saveFile = () => {
  file = "b";
};

export const openRecords = (sync: Sync) => {
  if (holder !== null || runs === 3) return;
  runs += 1;
  holder = sync;
  memory = { ...memory, [sync]: [...saved] };
};

export const syncPage = (sync: Sync) => {
  const versions = memory[sync];
  if (versions === null) return;
  const decision = decideDesignWrite({ versions, sent: null }, card, file);
  if (decision === "write") {
    revisions += 1;
    card = { base: revisions, body: file };
  }
  if (decision !== "refuse") {
    memory = { ...memory, [sync]: [file] };
    saved = [file];
  }
};

export const closeRecords = (sync: Sync) => {
  if (memory[sync] === null) return;
  memory = { ...memory, [sync]: null };
  holder = null;
};

export const personDeletes = () => {
  if (card === null) return;
  wasDeleted = true;
  card = null;
};

export const deletedCardStaysDeleted = () => !wasDeleted || card === null;

export const boundedRuns = () => runs <= 3;
