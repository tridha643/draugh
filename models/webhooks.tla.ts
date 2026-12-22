// why: each call touches one in-memory map without yielding, so each is one step. `CAP` scales down `MAX_WEBHOOKS_PER_BOARD`. Not checked: the HTTP delivery and registrations lost on restart.
type Id = "mine" | "theirs" | "third";

const CAP = 2;
const LAST_TICK = 3;

let now = 0;
let expiresAt: Record<Id, number | null> = { mine: null, theirs: null, third: null };
let firedExpired = false;
let refusedWithRoom = false;

const isLive = (id: Id) => {
  const expiry = expiresAt[id];
  return expiry !== null && expiry > now;
};
const liveCount = () => Number(isLive("mine")) + Number(isLive("theirs")) + Number(isLive("third"));
const kept = (id: Id) => (isLive(id) ? expiresAt[id] : null);
const dropExpired = () => {
  expiresAt = { mine: kept("mine"), theirs: kept("theirs"), third: kept("third") };
};
const size = () =>
  Number(expiresAt.mine !== null) + Number(expiresAt.theirs !== null) + Number(expiresAt.third !== null);

export const tick = () => {
  if (now < LAST_TICK) now += 1;
};

export const register = (id: Id, ttl: 1 | 2) => {
  dropExpired();
  if (expiresAt[id] === null && size() === CAP) {
    if (liveCount() < CAP) refusedWithRoom = true;
    return;
  }
  expiresAt[id] = now + ttl;
};

export const remove = (id: Id) => {
  expiresAt[id] = null;
};

export const publish = () => {
  dropExpired();
  const expired = (id: Id) => expiresAt[id] !== null && !isLive(id);
  if (expired("mine") || expired("theirs") || expired("third")) firedExpired = true;
};

export const staysWithinCap = () => size() <= CAP;
export const expiredHooksNeverFire = () => !firedExpired;
export const expiredHooksFreeTheirRoom = () => !refusedWithRoom;
