import { afterEach, describe, expect, it, vi } from "vitest";
import { relativeTime, snapshotLabel, toSnapshots } from "./activity";
import { DeskClient } from "./server-sync/deskClient";

const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("activity snapshots", () => {
  it("parses wire snapshots, dropping entries without a valid sha", () => {
    expect(
      toSnapshots([
        { sha: SHA, shortSha: "0123456", message: "canvas", author: "tri@mac", at: "2026-01-01T00:00:00Z", isHead: true },
        { sha: "fedcba9", message: "first version", card: "hero" },
        { sha: "HEAD", message: "bogus" },
        "nope",
      ]),
    ).toEqual([
      { sha: SHA, shortSha: "0123456", message: "canvas", author: "tri@mac", at: "2026-01-01T00:00:00Z", isHead: true, card: null },
      { sha: "fedcba9", shortSha: "fedcba9", message: "first version", author: "", at: "", isHead: false, card: "hero" },
    ]);
    expect(toSnapshots(null)).toEqual([]);
  });

  it("turns commit subjects into concise summaries", () => {
    expect(snapshotLabel("canvas")).toBe("Edited canvas");
    expect(snapshotLabel("canvas draw")).toBe("Agent drew on canvas");
    expect(snapshotLabel("place hero")).toBe("Moved hero");
    expect(snapshotLabel("delete hero")).toBe("Deleted hero");
    expect(snapshotLabel("mark m3")).toBe("Note m3");
    expect(snapshotLabel("palette peach")).toBe("Palette → peach");
    expect(snapshotLabel("connect a -> b")).toBe("Connected a → b");
    expect(snapshotLabel("disconnect a -> b")).toBe("Disconnected a → b");
    expect(snapshotLabel(`revert hero to ${SHA}`)).toBe("Reverted hero to 0123456");
    expect(snapshotLabel("restore snapshot 0123456")).toBe("Restored snapshot 0123456");
    expect(snapshotLabel("write hero")).toBe("Write hero");
    expect(snapshotLabel("  ")).toBe("Update");
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-03-10T12:00:00Z");
    expect(relativeTime("2026-03-10T11:59:30Z", now)).toBe("just now");
    expect(relativeTime("2026-03-10T11:58:00Z", now)).toBe("2m ago");
    expect(relativeTime("2026-03-10T09:00:00Z", now)).toBe("3h ago");
    expect(relativeTime("2026-03-08T12:00:00Z", now)).toBe("2d ago");
    expect(relativeTime("2026-01-01T00:00:00Z", now)).toBe("2026-01-01");
    expect(relativeTime("not a date", now)).toBe("");
  });
});

describe("activity client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fetches board history and posts restores on the client's board", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = url.includes("/history") ? { snapshots: [{ sha: SHA, message: "canvas", isHead: true }] } : { sha: SHA, seq: 9, restoredFrom: "fedcba9" };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const client = new DeskClient("http://desk.test", "retry-flow");
    expect(await client.boardHistory()).toBeNull();
    client.online = true;
    expect(await client.boardHistory(5)).toMatchObject([{ sha: SHA, isHead: true }]);
    expect(calls[0]?.url).toBe("http://desk.test/v1/board/history?limit=5&board=retry-flow");
    expect(await client.restoreBoard("fedcba9")).toEqual({ sha: SHA, seq: 9 });
    expect(calls[1]).toMatchObject({ url: "http://desk.test/v1/board/restore?board=retry-flow", init: { method: "POST", body: JSON.stringify({ targetSha: "fedcba9" }) } });
  });

  it("reports a rejected restore as null", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }));
    const client = new DeskClient("http://desk.test");
    client.online = true;
    expect(await client.restoreBoard("fedcba9")).toBeNull();
  });
});
