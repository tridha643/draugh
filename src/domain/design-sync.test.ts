import { expect, it } from "vitest";
import { decideDesignWrite, isReplayKept, isSyncDue, ownVersions, writeToReplay } from "./design-sync.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "./limits.ts";

const card = (body: string, base = "v1") => ({ base, body });

it("writes over its own versions only", () => {
  const unsent = (...versions: ReadonlyArray<string | null>) => ({ versions, sent: null });
  expect(decideDesignWrite(unsent(null), null, "new")).toBe("write");
  expect(decideDesignWrite(unsent("old"), card("old"), "new")).toBe("write");
  expect(decideDesignWrite(unsent(null), card("new"), "new")).toBe("skip");
  expect(decideDesignWrite(unsent(null), card("theirs"), "new")).toBe("refuse");
  expect(decideDesignWrite(unsent("old"), null, "new")).toBe("refuse");
});

it("replays an unconfirmed write that can still land and that a new write can't block", () => {
  const created = { base: null, body: "sent" };
  expect(writeToReplay(created, null, "new")).toBe(created);
  expect(writeToReplay(created, card("sent"), "sent")).toBeNull();
  expect(writeToReplay(null, null, "new")).toBeNull();
  const updated = { base: "v1", body: "sent" };
  expect(writeToReplay(updated, card("old"), "old")).toBe(updated);
  expect(writeToReplay(updated, card("old"), "new")).toBeNull();
  expect(writeToReplay(updated, card("old", "v2"), "old")).toBeNull();
  expect(writeToReplay(updated, null, "old")).toBeNull();
});

it("recognizes the Card before or after an unconfirmed write", () => {
  const updated = { versions: ["old"], sent: { base: "v1", body: "sent" } };
  expect(decideDesignWrite(updated, card("old"), "new")).toBe("write");
  expect(decideDesignWrite(updated, card("sent", "v2"), "new")).toBe("write");
  expect(decideDesignWrite(updated, card("theirs", "v2"), "new")).toBe("refuse");
  expect(decideDesignWrite(updated, null, "new")).toBe("refuse");
});

it("gives up creating a Card once one exists", () => {
  const created = { versions: [null], sent: { base: null, body: "sent" } };
  expect(ownVersions(created, card("sent"))).toEqual(["sent"]);
  expect(ownVersions(created, null)).toEqual([null, "sent"]);
  expect(ownVersions({ versions: ["old", "sent"], sent: created.sent }, card("old"))).toEqual(["old", "sent"]);
});

it("trusts a replay while the Board must still know its key", () => {
  expect(isReplayKept(5, 5)).toBe(true);
  expect(isReplayKept(5, 4 + MAX_IDEMPOTENCY_ENTRIES)).toBe(true);
  expect(isReplayKept(5, 5 + MAX_IDEMPOTENCY_ENTRIES)).toBe(false);
  expect(isReplayKept(5, 4)).toBe(false);
});

it("syncs a folder that changed and settled, or that is due a retry", () => {
  const watch = { seen: "b", synced: "a", pollsToRetry: Infinity };
  expect(isSyncDue(watch, "b")).toBe(true);
  expect(isSyncDue(watch, "c")).toBe(false);
  expect(isSyncDue({ ...watch, synced: "b" }, "b")).toBe(false);
  expect(isSyncDue({ ...watch, synced: "b", pollsToRetry: 1 }, "b")).toBe(false);
  expect(isSyncDue({ ...watch, synced: "b", pollsToRetry: 0 }, "b")).toBe(true);
  expect(isSyncDue({ ...watch, synced: "b", pollsToRetry: -1 }, "b")).toBe(true);
  expect(isSyncDue({ ...watch, synced: "b", pollsToRetry: 0 }, "c")).toBe(false);
});
