import { expect, it } from "vitest";
import { decideDesignWrite, isSyncDue } from "./design-sync.ts";

it("writes over its own versions only", () => {
  expect(decideDesignWrite([null], null, "new")).toBe("write");
  expect(decideDesignWrite(["old", "sent"], "sent", "new")).toBe("write");
  expect(decideDesignWrite([null], "new", "new")).toBe("skip");
  expect(decideDesignWrite([null], "theirs", "new")).toBe("refuse");
  expect(decideDesignWrite(["old"], null, "new")).toBe("refuse");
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
