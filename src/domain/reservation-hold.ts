import type { InstanceId } from "./board-ids.ts";

export const RESERVE_ACTIONS = ["claim", "renew", "release"] as const;

export interface Hold {
  readonly instance: InstanceId;
  readonly note: string | null;
  readonly since: string;
  readonly expiresAt: string;
  readonly wantedBy: InstanceId | null;
}

interface HoldChange {
  readonly action: (typeof RESERVE_ACTIONS)[number];
  readonly instance: InstanceId;
  readonly isHuman: boolean;
  // why: a person's click can arrive after the reservation they saw passed to the next agent.
  readonly seen: Pick<Hold, "instance" | "since"> | null;
  readonly note: string | null;
  readonly now: string;
  readonly until: string;
}

const releasedHold = (held: Hold, { instance, isHuman, seen, now, until }: HoldChange): Hold | null | "refused" => {
  if (isHuman) return seen?.instance === held.instance && seen.since === held.since ? null : "refused";
  if (held.instance === instance) {
    return held.wantedBy && { instance: held.wantedBy, note: null, since: now, expiresAt: until, wantedBy: null };
  }
  return held.wantedBy === instance ? { ...held, wantedBy: null } : "refused";
};

const claimedHold = (held: Hold | null, change: HoldChange): Hold | "refused" => {
  const { action, instance, note, now, until } = change;
  if (held?.instance === instance) return { ...held, note: note ?? held.note, expiresAt: until };
  // why: a renewal that could reserve again would undo a person clearing it.
  if (action === "renew") return "refused";
  if (held !== null) return { ...held, wantedBy: held.wantedBy ?? instance };
  return { instance, note, since: now, expiresAt: until, wantedBy: null };
};

export const nextHold = (saved: Hold | null, change: HoldChange): Hold | null | "refused" => {
  const held = saved !== null && saved.expiresAt > change.now ? saved : null;
  return change.action === "release" ? held && releasedHold(held, change) : claimedHold(held, change);
};
