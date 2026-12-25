import { describe, expect, it } from "vitest";
import { iid } from "../../test/fakes.ts";
import { type Hold, nextHold } from "./reservation-hold.ts";

const claude = iid("claude@mac");
const codex = iid("codex@vps-1");
const held: Hold = { instance: claude, note: "copy", since: "1", expiresAt: "5", wantedBy: null };
const waited: Hold = { ...held, wantedBy: codex };

const next = (saved: Hold | null, action: "claim" | "renew" | "release", instance = codex, more = {}) =>
  nextHold(saved, { action, instance, isHuman: false, seen: null, note: null, now: "3", until: "9", ...more });

describe("domain/reservation-hold nextHold", () => {
  it("gives a free or ended card to whoever claims it", () => {
    const fresh = { instance: codex, note: "chart", since: "3", expiresAt: "9", wantedBy: null };
    expect(next(null, "claim", codex, { note: "chart" })).toEqual(fresh);
    for (const expiresAt of ["2", "3"]) {
      expect(next({ ...waited, expiresAt }, "claim", codex, { note: "chart" })).toEqual(fresh);
    }
  });

  it("keeps the holder and its end time when another agent claims, and queues only the first", () => {
    expect(next(held, "claim")).toEqual(waited);
    expect(next(waited, "claim", iid("gemini@vm"))).toEqual(waited);
  });

  it("extends the holder's own reservation and keeps its note and waiter", () => {
    for (const action of ["claim", "renew"] as const) {
      expect(next(waited, action, claude)).toEqual({ ...waited, expiresAt: "9" });
      expect(next(waited, action, claude, { note: "art" })).toEqual({ ...waited, note: "art", expiresAt: "9" });
    }
  });

  it("never renews a reservation that is gone, ended or someone else's", () => {
    expect(next(null, "renew", claude)).toBe("refused");
    expect(next({ ...held, expiresAt: "3" }, "renew", claude)).toBe("refused");
    expect(next(held, "renew")).toBe("refused");
  });

  it("passes a release to the waiting agent, or frees the card", () => {
    expect(next(held, "release", claude)).toBeNull();
    const passed = { instance: codex, note: null, since: "3", expiresAt: "9", wantedBy: null };
    expect(next(waited, "release", claude)).toEqual(passed);
    expect(next(null, "release")).toBeNull();
  });

  it("lets a waiter leave the queue but refuses everyone else", () => {
    expect(next(waited, "release")).toEqual(held);
    expect(next(waited, "release", iid("gemini@vm"))).toBe("refused");
    expect(next({ ...held, expiresAt: "3" }, "release")).toBeNull();
  });

  it("lets a person clear only the reservation they saw", () => {
    const clear = (saved: Hold | null, seen: object | null) =>
      next(saved, "release", iid("tri@mac"), { isHuman: true, seen });
    expect(clear(waited, { instance: claude, since: "1" })).toBeNull();
    expect(clear(waited, { instance: codex, since: "1" })).toBe("refused");
    expect(clear(waited, { instance: claude, since: "0" })).toBe("refused");
    expect(clear(waited, null)).toBe("refused");
    expect(clear(null, { instance: claude, since: "1" })).toBeNull();
    expect(clear({ ...held, expiresAt: "3" }, null)).toBeNull();
  });
});
