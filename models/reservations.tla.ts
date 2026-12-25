// why: `changeReservation` checks the token, reads the clock and saves under the Board's row lock, so each change is one step. `codexStarts` and `codexFinishes` split a call that waits for that lock. Times are digits, which sort like ISO times. Not checked: a second Card, notes, deleted Cards and separate servers' clocks. Card writes never read a reservation, so they aren't here.
import { type Hold, nextHold } from "../src/domain/reservation-hold.ts";

type Agent = "claude@a" | "codex@b" | "gemini@c";
type Action = "claim" | "renew" | "release";

const LAST_TICK = 3;
const HELD_FOR = 2;

let now = 0;
let saved: Hold | null = null;
let codexWaitsTo: Action | null = null;
let codexAccess: "granted" | "revoked" | "cleaned up" = "granted";
let seen: { instance: Hold["instance"]; since: string } | null = null;
let changedByOther = false;
let queueJumped = false;
let waiterSkipped = false;
let revived = false;
let clearedWrongly = false;

const live = () => (saved !== null && saved.expiresAt > String(now) ? saved : null);

const change = (action: Action, caller: Agent | "tri@mac") =>
  nextHold(saved, {
    action,
    instance: caller as Hold["instance"],
    isHuman: caller === "tri@mac",
    seen,
    note: null,
    now: String(now),
    until: String(now + HELD_FOR),
  });

const holderAndEnd = (hold: Hold | null) => hold && `${hold.instance} until ${hold.expiresAt}`;

export const tick = () => {
  if (now < LAST_TICK) now += 1;
};

const applyChange = (action: Action, agent: Agent) => {
  const before = live();
  const next = change(action, agent);
  if (next === "refused") return;
  if (before === null) {
    if (action === "renew") revived = true;
  } else if (before.instance !== agent) {
    if (holderAndEnd(next) !== holderAndEnd(before)) changedByOther = true;
    if (before.wantedBy !== null && before.wantedBy !== agent && next?.wantedBy !== before.wantedBy) queueJumped = true;
  } else if (before.wantedBy !== null) {
    const nextInLine = action === "release" ? next?.instance : next?.wantedBy;
    if (nextInLine !== before.wantedBy) waiterSkipped = true;
  }
  saved = next;
};

export const reserve = (action: Action, agent: "claude@a" | "gemini@c") => applyChange(action, agent);

export const codexStarts = (action: Action) => {
  codexWaitsTo = action;
};

export const codexFinishes = () => {
  if (codexWaitsTo !== null) {
    if (codexAccess === "granted") applyChange(codexWaitsTo, "codex@b");
    codexWaitsTo = null;
  }
};

export const personRevokesCodex = () => {
  if (codexAccess === "granted") codexAccess = "revoked";
};

export const cleanUpAfterCodex = () => {
  codexAccess = "cleaned up";
  if (saved?.instance === "codex@b") saved = null;
  else if (saved?.wantedBy === "codex@b") saved = { ...saved, wantedBy: null };
};

export const personLooks = () => {
  const shown = live();
  if (shown === null) return;
  if (seen === null) seen = { instance: shown.instance, since: shown.since };
};

export const personClears = () => {
  const before = live();
  const next = change("release", "tri@mac");
  const sawIt = before === null || (seen?.instance === before.instance && seen.since === before.since);
  if (sawIt !== (next === null)) clearedWrongly = true;
  if (next !== "refused") saved = next;
};

export const onlyItsHolderChangesALiveReservation = () => !changedByOther;
export const theFirstWaiterKeepsItsPlace = () => !queueJumped;
export const releasingPassesItToTheWaiter = () => !waiterSkipped;
export const renewingNeverBringsOneBack = () => !revived;
export const aPersonClearsExactlyTheOneTheySaw = () => !clearedWrongly;
export const aRevokedAgentNeitherHoldsNorWaits = () =>
  codexAccess !== "cleaned up" || (saved?.instance !== "codex@b" && saved?.wantedBy !== "codex@b");
export const nobodyWaitsForTheirOwnReservation = () => saved === null || saved.wantedBy !== saved.instance;
export const everyReservationEnds = () => saved === null || saved.expiresAt <= String(now + HELD_FOR);
