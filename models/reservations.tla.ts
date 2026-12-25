// why: `changeReservation` reads and saves under the Board's row lock, so each call is one step. Times are digits, which sort like ISO times. Not checked: a second Card, notes, revoked agents, deleted Cards and separate servers' clocks. Card writes never read a reservation, so they aren't here.
import { type Hold, nextHold } from "../src/domain/reservation-hold.ts";

type Agent = "claude@a" | "codex@b" | "gemini@c";
type Action = "claim" | "renew" | "release";

const LAST_TICK = 3;

let now = 0;
let saved: Hold | null = null;
let changedByOther = false;
let queueJumped = false;
let waiterSkipped = false;
let revived = false;
let clearingFailed = false;

const change = (action: Action, caller: Agent | "tri@mac", ttl: 1 | 2) =>
  nextHold(saved, {
    action,
    instance: caller as Hold["instance"],
    isHuman: caller === "tri@mac",
    note: null,
    now: String(now),
    until: String(now + ttl),
  });

const holderAndEnd = (hold: Hold | null) => hold && `${hold.instance} until ${hold.expiresAt}`;

export const tick = () => {
  if (now < LAST_TICK) now += 1;
};

export const reserve = (action: Action, agent: Agent, ttl: 1 | 2) => {
  const before = saved !== null && saved.expiresAt > String(now) ? saved : null;
  const next = change(action, agent, ttl);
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

export const personClears = () => {
  const next = change("release", "tri@mac", 1);
  if (next !== null) clearingFailed = true;
  if (next !== "refused") saved = next;
};

export const onlyItsHolderChangesALiveReservation = () => !changedByOther;
export const theFirstWaiterKeepsItsPlace = () => !queueJumped;
export const releasingPassesItToTheWaiter = () => !waiterSkipped;
export const renewingNeverBringsOneBack = () => !revived;
export const aPersonCanAlwaysClearIt = () => !clearingFailed;
export const nobodyWaitsForTheirOwnReservation = () => saved === null || saved.wantedBy !== saved.instance;
export const everyReservationEnds = () => saved === null || saved.expiresAt <= String(now + 2);
