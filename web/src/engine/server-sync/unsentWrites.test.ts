// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Card, Mark } from "../../types";
import { DeskClient } from "./deskClient";

interface SentRequest {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
  readonly key: string | null;
  readonly keepalive: boolean;
  readonly answer: (reply: number | "lost") => Promise<void>;
}

class FakeStream {
  static readonly CLOSED = 2;
  static latest: FakeStream | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  constructor() {
    FakeStream.latest = this;
  }
  addEventListener(): void {}
  close(): void {}
}

const settle = () => vi.advanceTimersByTimeAsync(0);

const heldServer = () => {
  const sent: SentRequest[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      sent.push({
        method: init.method ?? "GET",
        path: url.replace("https://desk.example", ""),
        body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        key: new Headers(init.headers).get("Idempotency-Key"),
        keepalive: init.keepalive ?? false,
        answer: async (reply) => {
          if (reply === "lost") reject(new TypeError("Failed to fetch"));
          else resolve(new Response(JSON.stringify({ answered: init.method }), { status: reply }));
          await settle();
        },
      });
    }));
  return sent;
};

const liveClient = () => {
  const client = new DeskClient("https://desk.example");
  client.online = true;
  const pending: number[] = [];
  client.onPending = (count) => pending.push(count);
  return { client, pending };
};

const cardAt = (x: number, id = "hero"): Card => ({
  id,
  kind: "html",
  title: "Hero",
  order: 0,
  url: `/s/${id}`,
  rev: 1,
  frame: { x, y: 0, w: 100, h: 100 },
});

const noteSaying = (text: string, id = "m1"): Mark => ({
  id,
  label: "#1",
  cardId: null,
  status: "open",
  note: { text, dx: 0, dy: 0 },
});

const steps = (sent: readonly SentRequest[]) =>
  sent.map(({ method, path, body }) => `${method} ${path} ${String(body?.x ?? body?.text ?? body?.canvas ?? body?.h ?? "")}`.trim());

const canvas = (name: string) => JSON.stringify({ canvas: name });
const RETRY_MS = 2000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  FakeStream.latest = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("replaying unsent writes", () => {
  it("sends one write at a time in the order they were made, each with its own body and answer", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    const moved = client.patchFrame(cardAt(10), 0);
    await sent[0]!.answer("lost");
    const deleted = client.deleteCard("old");
    const saved = client.saveCanvas(canvas("a"));
    const moreMoved = client.patchFrame(cardAt(7, "other"), 0);
    const painted = client.setPalette("light");
    await settle();
    expect(pending).toEqual([1, 2, 3, 4, 5]);
    expect(sent).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(RETRY_MS);
    const expected = [
      "PATCH /v1/cards/hero/frame 10",
      "DELETE /v1/cards/old",
      "PUT /v1/board/canvas a",
      "PATCH /v1/cards/other/frame 7",
      "PUT /v1/board/palette",
    ];
    for (let index = 0; index < expected.length; index += 1) {
      expect(steps(sent.slice(1))).toEqual(expected.slice(0, index + 1));
      await sent.at(-1)!.answer(200);
    }
    expect(sent).toHaveLength(6);
    expect(pending).toEqual([1, 2, 3, 4, 5, 4, 3, 2, 1, 0]);
    expect(await Promise.all([moved, deleted, saved, moreMoved, painted])).toEqual([
      { answered: "PATCH" },
      true,
      true,
      { answered: "PATCH" },
      { answered: "PUT" },
    ]);
  });

  it("queues a write made during a replay behind the older ones and sends it in the same replay", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    void client.saveCanvas(canvas("a"));
    await sent[0]!.answer("lost");
    void client.deleteCard("old");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    const late = client.saveCanvas(canvas("b"));
    await settle();
    expect(sent).toHaveLength(2);
    expect(pending).toEqual([1, 2, 3]);
    for (const index of [1, 2, 3]) await sent[index]!.answer(200);
    expect(steps(sent.slice(1))).toEqual(["PUT /v1/board/canvas a", "DELETE /v1/cards/old", "PUT /v1/board/canvas b"]);
    expect(await late).toBe(true);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(sent).toHaveLength(4);
  });

  it("does not send a write twice when replays overlap or the timer comes due during one", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    void client.deleteCard("b");
    const replay = client.replay();
    void client.replay();
    void client.deleteCard("c");
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    void client.replay();
    await settle();
    expect(steps(sent)).toEqual(["DELETE /v1/cards/a", "DELETE /v1/cards/a"]);
    for (const index of [1, 2, 3]) await sent[index]!.answer(200);
    await replay;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(steps(sent.slice(1))).toEqual(["DELETE /v1/cards/a", "DELETE /v1/cards/b", "DELETE /v1/cards/c"]);
    expect(pending).toEqual([1, 2, 3, 2, 1, 0]);
  });

  it("retries two seconds after each failure, starting again at the write that failed", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS / 2);
    void client.deleteCard("b");
    await vi.advanceTimersByTimeAsync(RETRY_MS / 2 - 1);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    await sent[1]!.answer(200);
    await sent[2]!.answer("lost");
    expect(pending).toEqual([1, 2, 1]);
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
    expect(sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await sent[3]!.answer(200);
    expect(steps(sent)).toEqual(["DELETE /v1/cards/a", "DELETE /v1/cards/a", "DELETE /v1/cards/b", "DELETE /v1/cards/b"]);
    expect(pending.at(-1)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replays at once when asked, and the waiting timer does not start a second replay", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    expect(vi.getTimerCount()).toBe(1);
    void client.replay();
    expect(sent).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
    await sent[1]!.answer(200);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(sent).toHaveLength(2);
  });

  it("still replays and settles when nothing listens for the pending count", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    client.onPending = null;
    const deleted = client.deleteCard("a");
    await sent[0]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[1]!.answer(200);
    expect(await deleted).toBe(true);
  });
});

describe("which failures keep a write", () => {
  it.each([502, 503, 504, "lost"] as const)("keeps the write after %s, on the first try and on a replay", async (failure) => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    const saved = client.saveCanvas(canvas("a"));
    await sent[0]!.answer(failure);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[1]!.answer(failure);
    expect(pending).toEqual([1]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[2]!.answer(200);
    expect(await saved).toBe(true);
    expect(steps(sent)).toEqual(Array.from({ length: 3 }, () => "PUT /v1/board/canvas a"));
  });

  it.each([400, 401, 403, 404, 409, 500])("drops the write after %i without holding up the ones behind it", async (refusal) => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    const refused = client.saveCanvas(canvas("refused"));
    await sent[0]!.answer(refusal);
    expect(await refused).toBe(false);
    expect(pending).toEqual([]);

    const refusedOnReplay = client.deleteCard("a");
    await sent[1]!.answer("lost");
    const next = client.deleteCard("b");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[2]!.answer(refusal);
    await sent[3]!.answer(200);
    expect(await refusedOnReplay).toBe(false);
    expect(await next).toBe(true);
    expect(pending).toEqual([1, 2, 1, 0]);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(sent).toHaveLength(4);
    expect(client.online).toBe(true);
  });

  it("asks the page to sign in again when a replayed write is unauthorized", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    const onUnauthorized = vi.fn();
    window.addEventListener("draugh:unauthorized", onUnauthorized);
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[1]!.answer(401);
    window.removeEventListener("draugh:unauthorized", onUnauthorized);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("holds 200 writes and refuses the next one, then has room again after a replay", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    const held = [client.deleteCard("card-0")];
    await sent[0]!.answer("lost");
    for (let index = 1; index < 200; index += 1) held.push(client.deleteCard(`card-${index}`));
    await settle();
    expect(pending).toHaveLength(200);
    expect(await client.deleteCard("over-limit")).toBe(false);
    expect(pending.at(-1)).toBe(200);
    expect(pending).toHaveLength(200);

    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[1]!.answer(200);
    held.push(client.deleteCard("card-200"));
    for (let index = 2; index <= 201; index += 1) await sent[index]!.answer(200);
    expect(steps(sent.slice(1))).toEqual(Array.from({ length: 201 }, (_, index) => `DELETE /v1/cards/card-${index}`));
    expect(new Set(await Promise.all(held))).toEqual(new Set([true]));
  });

  it("drops an older save that fails after a newer save of the same thing was sent", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    const older = client.saveCanvas(canvas("a"));
    const newer = client.saveCanvas(canvas("b"));
    await sent[0]!.answer("lost");
    expect(await older).toBe(false);
    expect(pending).toEqual([]);
    await sent[1]!.answer("lost");
    expect(pending).toEqual([1]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[2]!.answer(200);
    expect(await newer).toBe(true);
    expect(steps(sent)).toEqual(["PUT /v1/board/canvas a", "PUT /v1/board/canvas b", "PUT /v1/board/canvas b"]);
  });

  it("keeps both writes when different things fail together", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    void client.saveCanvas(canvas("a"));
    void client.deleteCard("b");
    await sent[1]!.answer("lost");
    await sent[0]!.answer("lost");
    expect(pending).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[2]!.answer(200);
    await sent[3]!.answer(200);
    expect(steps(sent.slice(2))).toEqual(["DELETE /v1/cards/b", "PUT /v1/board/canvas a"]);
  });

  it("sends and holds nothing while offline or read-only", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    client.readonly = true;
    expect(await client.deleteCard("a")).toBe(false);
    client.readonly = false;
    client.online = false;
    expect(await client.saveCanvas(canvas("a"))).toBe(false);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(sent).toEqual([]);
    expect(pending).toEqual([]);
  });
});

describe("writes with an idempotency key", () => {
  it("never replays a keyed write by itself", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    const created = client.createCard("new", { kind: "md", title: "New", content: "hi", frame: { x: 0, y: 0, w: 1, h: 1 } }, 0);
    const forked = client.forkCard("hero");
    const reverted = client.revertCard("hero", "sha");
    for (const request of [...sent]) await request.answer("lost");
    expect(await Promise.all([created, forked, reverted])).toEqual([false, null, false]);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect(sent).toHaveLength(3);
    expect(pending).toEqual([]);
    expect(sent[0]!.key).toBe(sent[0]!.body?.idempotencyKey);
    expect(new Set(sent.map(({ body }) => body?.idempotencyKey)).size).toBe(3);
  });

  it("retries a new note and a review with the key of the first try", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    for (const reply of ["lost", 503, 200] as const) {
      void client.postNote(noteSaying("hi", "local-1"), null);
      void client.submitFeedback({ message: "ship it" });
      await sent.at(-2)!.answer(reply);
      await sent.at(-1)!.answer(reply);
    }
    const keysFor = (path: string) => new Set(sent.filter((request) => request.path === path).map(({ key }) => key));
    expect(sent).toHaveLength(6);
    expect(keysFor("/v1/marks")).toEqual(new Set(["local-1"]));
    expect(keysFor("/v1/feedback/submit").size).toBe(1);
    expect(keysFor("/v1/feedback/submit").has(null)).toBe(false);
  });
});

describe("card frame writes", () => {
  it("replaces a waiting move, but keeps one whose fields the newer write leaves out", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(cardAt(10), 0);
    void client.patchFrame(cardAt(20), 0);
    const fitted = client.patchAutoFitHeight("hero", 300);
    const refitted = client.patchAutoFitHeight("hero", 400);
    expect(sent).toHaveLength(1);
    await sent[0]!.answer(200);
    expect(sent).toHaveLength(2);
    await sent[1]!.answer(200);
    await sent[2]!.answer(200);
    expect(steps(sent)).toEqual(["PATCH /v1/cards/hero/frame 10", "PATCH /v1/cards/hero/frame 20", "PATCH /v1/cards/hero/frame 400"]);
    expect(await fitted).toEqual(await refitted);
  });

  it("holds a waiting move until the failed one is replayed, and still lets newer moves replace it", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    void client.patchFrame(cardAt(10), 0);
    void client.patchFrame(cardAt(20), 0);
    await sent[0]!.answer("lost");
    void client.patchFrame(cardAt(30), 0);
    void client.patchAutoFitHeight("hero", 400);
    await settle();
    expect(pending).toEqual([1]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    for (const index of [1, 2, 3]) await sent[index]!.answer(200);
    expect(steps(sent.slice(1))).toEqual(["PATCH /v1/cards/hero/frame 10", "PATCH /v1/cards/hero/frame 30", "PATCH /v1/cards/hero/frame 400"]);
    expect(pending).toEqual([1, 0]);
  });

  it("sends the next move after a refused one", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    const refused = client.patchFrame(cardAt(10), 0);
    const next = client.patchFrame(cardAt(20), 0);
    await sent[0]!.answer(409);
    await sent[1]!.answer(200);
    expect(await refused).toBeNull();
    expect(await next).toEqual({ answered: "PATCH" });
  });

  it("copies a waiting move once at page close, then sends it and later moves in order", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(cardAt(10), 0);
    const waiting = client.patchFrame(cardAt(20), 0);
    client.flushFrames();
    client.flushFrames();
    expect(steps(sent)).toEqual(["PATCH /v1/cards/hero/frame 10", "PATCH /v1/cards/hero/frame 20"]);
    expect(sent.map(({ keepalive }) => keepalive)).toEqual([true, true]);
    const later = client.patchAutoFitHeight("hero", 400);
    await sent[0]!.answer(200);
    expect(sent).toHaveLength(2);
    await sent[1]!.answer(200);
    await sent[2]!.answer(200);
    await sent[3]!.answer(200);
    expect(steps(sent.slice(2))).toEqual(["PATCH /v1/cards/hero/frame 20", "PATCH /v1/cards/hero/frame 400"]);
    expect(await Promise.all([waiting, later])).toEqual([{ answered: "PATCH" }, { answered: "PATCH" }]);
    client.flushFrames();
    expect(sent).toHaveLength(4);
  });

  it("copies the newest version again when the page closes a second time, and waits for both copies", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(cardAt(10), 0);
    void client.patchFrame(cardAt(20), 0);
    client.flushFrames();
    void client.patchFrame(cardAt(30), 0);
    client.flushFrames();
    expect(steps(sent.slice(1))).toEqual(["PATCH /v1/cards/hero/frame 20", "PATCH /v1/cards/hero/frame 30"]);
    await sent[0]!.answer(200);
    await sent[2]!.answer(200);
    expect(sent).toHaveLength(3);
    await sent[1]!.answer(200);
    expect(steps(sent.slice(3))).toEqual(["PATCH /v1/cards/hero/frame 30"]);
  });

  it.each([200, "lost"] as const)("keeps a failed move and the restack behind it when a closing page survives (copy: %s)", async (copy) => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    const moved = client.patchFrame(cardAt(50), 0);
    const restacked = client.patchFrame(cardAt(50), 4, false);
    client.flushFrames();
    await sent[1]!.answer(copy);
    await sent[0]!.answer("lost");
    expect(pending).toEqual([1]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[2]!.answer(200);
    await sent[3]!.answer(200);
    expect(sent.slice(2).map(({ body }) => body)).toEqual([{ x: 50, y: 0, w: 100, h: 100, zIndex: 0 }, { zIndex: 4 }]);
    expect(await Promise.all([moved, restacked])).toEqual([{ answered: "PATCH" }, { answered: "PATCH" }]);
    expect(pending).toEqual([1, 0]);
  });

  it("starts fresh for a card once its last move is answered", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(cardAt(10), 0);
    await sent[0]!.answer(200);
    void client.patchFrame(cardAt(20), 0);
    expect(steps(sent)).toEqual(["PATCH /v1/cards/hero/frame 10", "PATCH /v1/cards/hero/frame 20"]);
  });

  it("counts a waiting move as unsettled, and counts each request it sends once", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(cardAt(10), 0);
    void client.patchFrame(cardAt(20), 0);
    expect(client.cardWriteCount).toBe(1);
    const settled = vi.fn();
    void client.cardWritesSettled().then(settled);
    await sent[0]!.answer("lost");
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[1]!.answer(200);
    expect(settled).not.toHaveBeenCalled();
    expect(client.cardWriteCount).toBe(2);
    await sent[2]!.answer(200);
    expect(settled).toHaveBeenCalledTimes(1);
  });
});

describe("note updates", () => {
  it("sends one note's updates in order without holding up another note", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    const updates = [
      client.updateNote(noteSaying("one"), null),
      client.updateNote(noteSaying("two"), null),
      client.updateNote(noteSaying("three"), null),
      client.updateNote(noteSaying("other", "m2"), null),
    ];
    expect(steps(sent)).toEqual(["PATCH /v1/marks/m1 one", "PATCH /v1/marks/m2 other"]);
    await sent[1]!.answer(200);
    await sent[0]!.answer(500);
    await sent[2]!.answer(200);
    await sent[3]!.answer(200);
    expect(steps(sent.slice(2))).toEqual(["PATCH /v1/marks/m1 two", "PATCH /v1/marks/m1 three"]);
    expect(await Promise.all(updates)).toEqual([false, true, true, true]);
    void client.updateNote(noteSaying("four"), null);
    expect(steps(sent.slice(4))).toEqual(["PATCH /v1/marks/m1 four"]);
  });

  it("keeps a note's order through an outage, behind the writes already owed", async () => {
    const sent = heldServer();
    const { client, pending } = liveClient();
    void client.updateNote(noteSaying("one"), null);
    const newest = client.updateNote(noteSaying("two"), null);
    await sent[0]!.answer("lost");
    void client.deleteCard("old");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    for (const index of [1, 2, 3]) await sent[index]!.answer(200);
    expect(steps(sent.slice(1))).toEqual(["PATCH /v1/marks/m1 one", "DELETE /v1/cards/old", "PATCH /v1/marks/m1 two"]);
    expect(await newest).toBe(true);
    expect(pending).toEqual([1, 2, 1, 2, 1, 0]);
  });

  it("restores the Board only after owed writes and waiting note updates are saved", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.updateNote(noteSaying("one"), null);
    void client.updateNote(noteSaying("two"), null);
    void client.restoreBoard("sha");
    await sent[0]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await sent[1]!.answer(200);
    expect(steps(sent.slice(2))).toEqual(["PATCH /v1/marks/m1 two"]);
    await sent[2]!.answer(200);
    expect(steps(sent.slice(3))).toEqual(["POST /v1/board/restore"]);
  });

  it("does not restore the Board when a write before it is refused", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(cardAt(10), 0);
    const restored = client.restoreBoard("sha");
    await sent[0]!.answer(409);
    expect(await restored).toBeNull();
    expect(sent).toHaveLength(1);
  });
});

describe("closing the page and reconnecting", () => {
  it("marks only page-close writes keepalive, and replays them as ordinary requests", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.saveCanvas(canvas("a"), true);
    void client.updateNote(noteSaying("one"), null, true);
    void client.patchAutoFitHeight("hero", 300, true);
    void client.deleteCard("old");
    void client.saveCanvas(canvas("b"));
    void client.updateNote(noteSaying("one", "m2"), null);
    void client.patchAutoFitHeight("other", 300);
    expect(sent.map(({ keepalive }) => keepalive)).toEqual([true, true, true, true, false, false, false]);
    await sent[1]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(steps(sent.slice(7))).toEqual(["PATCH /v1/marks/m1 one"]);
    expect(sent[7]!.keepalive).toBe(false);
  });

  const connect = (client: DeskClient) => {
    vi.stubGlobal("EventSource", FakeStream);
    const onReconnect = vi.fn();
    const stop = client.subscribe(0, () => undefined, () => undefined, onReconnect);
    FakeStream.latest?.onopen?.();
    return { onReconnect, stop };
  };

  it("refreshes only after the last owed write is answered, including one made meanwhile", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    const { onReconnect, stop } = connect(client);
    FakeStream.latest?.onerror?.();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    FakeStream.latest?.onopen?.();
    expect(sent).toHaveLength(2);
    void client.deleteCard("b");
    await sent[1]!.answer(200);
    expect(onReconnect).not.toHaveBeenCalled();
    await sent[2]!.answer(200);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it("waits for a replay that was already running when the stream reconnects", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    const { onReconnect, stop } = connect(client);
    FakeStream.latest?.onerror?.();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    FakeStream.latest?.onopen?.();
    await settle();
    expect(sent).toHaveLength(2);
    expect(onReconnect).not.toHaveBeenCalled();
    await sent[1]!.answer(200);
    expect(sent).toHaveLength(2);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it("tries the owed writes once more when the replay that was running fails, then refreshes either way", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    const { onReconnect, stop } = connect(client);
    FakeStream.latest?.onerror?.();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    FakeStream.latest?.onopen?.();
    await sent[1]!.answer("lost");
    expect(sent).toHaveLength(3);
    expect(onReconnect).not.toHaveBeenCalled();
    await sent[2]!.answer("lost");
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it("still replays later writes after a replay with nothing to send", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    await client.replay();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(sent).toHaveLength(2);
  });

  it("refreshes at once when nothing is owed", () => {
    heldServer();
    const { client } = liveClient();
    const { onReconnect, stop } = connect(client);
    FakeStream.latest?.onerror?.();
    FakeStream.latest?.onopen?.();
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it("skips the refresh when the feed was closed before the owed writes finished", async () => {
    const sent = heldServer();
    const { client } = liveClient();
    const { onReconnect, stop } = connect(client);
    FakeStream.latest?.onerror?.();
    void client.deleteCard("a");
    await sent[0]!.answer("lost");
    FakeStream.latest?.onopen?.();
    stop();
    await sent[1]!.answer(200);
    expect(onReconnect).not.toHaveBeenCalled();
  });
});
