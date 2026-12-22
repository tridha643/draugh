// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEngine, setEngine } from "../../host";
import { DeskClient, linkStatus } from "./deskClient";
import { type DeskEvent } from "./deskEvents";

class FakeSocket {
  static opened: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.opened.push(this);
  }
  open(): void {
    this.onopen?.();
  }
  receive(data: string): void {
    this.onmessage?.({ data });
  }
  drop(): void {
    this.onclose?.();
  }
  close(): void {
    this.closed = true;
  }
}

class FakeEventSource {
  static readonly CLOSED = 2;
  static opened: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { type: string; data: string; lastEventId: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  readonly listeners = new Set<string>();
  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }
  addEventListener(type: string): void {
    this.listeners.add(type);
  }
  open(): void {
    this.onopen?.();
  }
  receive(type: string, data: string, lastEventId: string): void {
    this.onmessage?.({ type, data, lastEventId });
  }
  fail(readyState = this.readyState): void {
    this.readyState = readyState;
    this.onerror?.();
  }
  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
}

afterEach(() => {
  FakeSocket.opened = [];
  FakeEventSource.opened = [];
  resetEngine();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("DeskClient live transport over /v1/ws", () => {
  it("opens the board's socket on the host base, parses JSON frames, and resumes from the last seq", () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    setEngine({ baseUrl: "https://desk.example/u/tri" }, null);
    const events: DeskEvent[] = [];
    const statuses: string[] = [];
    const onReconnect = vi.fn();
    const stop = new DeskClient(undefined, "side").subscribe(
      3,
      (ev) => events.push(ev),
      (s) => statuses.push(s),
      onReconnect,
      "ws",
    );
    const first = FakeSocket.opened[0]!;
    expect(first.url).toBe("wss://desk.example/u/tri/v1/ws?since=3&board=side");
    first.open();
    first.receive(JSON.stringify({ seq: 7, type: "card.written", cardId: "a" }));
    first.receive("not json");
    expect(events).toEqual([{ seq: 7, type: "card.written", data: { seq: 7, type: "card.written", cardId: "a" } }]);
    expect(statuses).toEqual(["connecting", "live"]);

    first.drop();
    vi.advanceTimersByTime(1000);
    const second = FakeSocket.opened[1]!;
    expect(second.url).toBe("wss://desk.example/u/tri/v1/ws?since=7&board=side");
    second.open();
    expect(onReconnect).toHaveBeenCalled();

    stop();
    expect(second.closed).toBe(true);
    second.drop();
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.opened).toHaveLength(2);
  });

  it("does not sync on its first open, even after a failed attempt", () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const onReconnect = vi.fn();
    const stop = new DeskClient("https://desk.example").subscribe(0, () => undefined, () => undefined, onReconnect, "ws");
    FakeSocket.opened[0]?.onclose?.();
    vi.advanceTimersByTime(1000);
    FakeSocket.opened[1]?.onopen?.();
    expect(onReconnect).not.toHaveBeenCalled();
    stop();
  });

  it("without WebSocket reports the client's last known state and never connects", () => {
    vi.stubGlobal("WebSocket", undefined);
    const statuses: string[] = [];
    const stop = new DeskClient("https://desk.example").subscribe(0, () => undefined, (s) => statuses.push(s), undefined, "ws");
    stop();
    expect(statuses).toEqual(["offline"]);
  });
});

describe("DeskClient live transport over /v1/stream", () => {
  const subscribe = (client: DeskClient) => {
    const events: DeskEvent[] = [];
    const statuses: string[] = [];
    const onReconnect = vi.fn();
    const stop = client.subscribe(3, (ev) => events.push(ev), (s) => statuses.push(s), onReconnect);
    return { events, statuses, onReconnect, stop };
  };

  it("resumes from the last seq, backs off 1s then 2s after the stream closes, and stops for good once disposed", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new DeskClient("https://desk.example", "side");
    client.online = true;
    const { events, statuses, onReconnect, stop } = subscribe(client);
    const first = FakeEventSource.opened[0]!;
    expect(first.url).toBe("https://desk.example/v1/stream?since=3&board=side");
    expect(first.listeners.has("card.written")).toBe(true);
    expect(first.listeners.has("review.submitted")).toBe(true);
    first.open();
    expect(onReconnect).not.toHaveBeenCalled();
    first.receive("card.written", JSON.stringify({ cardId: "a" }), "7");
    first.receive("message", "not json", "");
    expect(events).toEqual([{ seq: 7, type: "card.written", data: { cardId: "a" } }]);

    first.fail();
    expect(statuses).toEqual(["connecting", "live", "reconnecting"]);
    vi.advanceTimersByTime(10_000);
    expect(FakeEventSource.opened).toHaveLength(1);
    first.open();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    first.fail(FakeEventSource.CLOSED);
    vi.advanceTimersByTime(999);
    expect(FakeEventSource.opened).toHaveLength(1);
    vi.advanceTimersByTime(1);
    const second = FakeEventSource.opened[1]!;
    expect(second.url).toBe("https://desk.example/v1/stream?since=7&board=side");
    first.open();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    second.fail(FakeEventSource.CLOSED);
    vi.advanceTimersByTime(1999);
    expect(FakeEventSource.opened).toHaveLength(2);
    vi.advanceTimersByTime(1);
    const third = FakeEventSource.opened[2]!;
    third.open();
    expect(onReconnect).toHaveBeenCalledTimes(2);
    expect(client.online).toBe(true);

    third.fail(FakeEventSource.CLOSED);
    stop();
    vi.advanceTimersByTime(10_000);
    expect(FakeEventSource.opened).toHaveLength(3);
  });

  it("syncs on the first open when the board loaded offline", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { onReconnect, stop } = subscribe(new DeskClient("https://desk.example"));
    FakeEventSource.opened[0]?.onopen?.();
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
    expect(FakeEventSource.opened[0]?.readyState).toBe(FakeEventSource.CLOSED);
  });

  it("without EventSource reports the client's last known state and never connects", () => {
    vi.stubGlobal("EventSource", undefined);
    const client = new DeskClient("https://desk.example");
    client.online = true;
    expect(subscribe(client).statuses).toEqual(["live"]);
  });
});

describe("connection status", () => {
  const dial = (client: DeskClient) => {
    const statuses: string[] = [];
    const stop = client.subscribe(0, () => undefined, (s) => statuses.push(s));
    return { statuses, stop };
  };

  it("names each transition: open is live, a drop after live or a loaded board is reconnecting, never reached is offline", () => {
    expect(linkStatus("connecting", "open", false)).toBe("live");
    expect(linkStatus("reconnecting", "open", true)).toBe("live");
    expect(linkStatus("offline", "open", false)).toBe("live");
    expect(linkStatus("live", "drop", false)).toBe("reconnecting");
    expect(linkStatus("reconnecting", "drop", false)).toBe("reconnecting");
    expect(linkStatus("connecting", "drop", true)).toBe("reconnecting");
    expect(linkStatus("connecting", "drop", false)).toBe("offline");
    expect(linkStatus("offline", "drop", false)).toBe("offline");
    expect(linkStatus("offline", "drop", true)).toBe("reconnecting");
  });

  it.each([
    [401, "denied"],
    [500, "offline"],
  ])("after the first Board read answers %i, a dead stream is %s", async (code, expected) => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: code }));
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new DeskClient("https://desk.example");
    await client.loadBoard();
    const { statuses, stop } = dial(client);
    const stream = FakeEventSource.opened[0]!;
    stream.readyState = FakeEventSource.CLOSED;
    stream.onerror?.();
    expect(statuses.at(-1)).toBe(expected);
    stop();
  });

  it("stays reconnecting across every failed retry, then returns to live", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new DeskClient("https://desk.example");
    client.online = true;
    const { statuses, stop } = dial(client);
    FakeEventSource.opened[0]!.onopen?.();
    for (const wait of [1000, 2000, 4000]) {
      const es = FakeEventSource.opened.at(-1)!;
      es.readyState = FakeEventSource.CLOSED;
      es.onerror?.();
      vi.advanceTimersByTime(wait);
    }
    expect(new Set(statuses.slice(2))).toEqual(new Set(["reconnecting"]));
    FakeEventSource.opened.at(-1)!.onopen?.();
    expect(statuses.at(-1)).toBe("live");
    stop();
  });

  it("reports offline when the board never loaded and the stream cannot open, and live once it does", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const { statuses, stop } = dial(new DeskClient("https://desk.example"));
    const first = FakeEventSource.opened[0]!;
    first.readyState = FakeEventSource.CLOSED;
    first.onerror?.();
    expect(statuses).toEqual(["connecting", "offline"]);
    vi.advanceTimersByTime(1000);
    FakeEventSource.opened[1]!.onopen?.();
    expect(statuses.at(-1)).toBe("live");
    stop();
  });

  it("treats a loaded board whose stream fails on the first try as reconnecting, not offline", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new DeskClient("https://desk.example");
    client.online = true;
    const { statuses, stop } = dial(client);
    FakeEventSource.opened[0]!.onerror?.();
    expect(statuses).toEqual(["connecting", "reconnecting"]);
    stop();
  });

  it("drops to reconnecting the moment the browser goes offline and redials at once when it is back", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new DeskClient("https://desk.example");
    client.online = true;
    const { statuses, stop } = dial(client);
    const first = FakeEventSource.opened[0]!;
    first.onopen?.();
    window.dispatchEvent(new Event("offline"));
    expect(statuses.at(-1)).toBe("reconnecting");
    first.readyState = FakeEventSource.CLOSED;
    first.onerror?.();
    vi.advanceTimersByTime(200);
    expect(FakeEventSource.opened).toHaveLength(1);
    window.dispatchEvent(new Event("online"));
    expect(FakeEventSource.opened).toHaveLength(2);
    vi.advanceTimersByTime(10_000);
    expect(FakeEventSource.opened).toHaveLength(2);
    stop();
    window.dispatchEvent(new Event("online"));
    expect(FakeEventSource.opened).toHaveLength(2);
  });
});

describe("writes made while the server is unreachable", () => {
  interface Call {
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
  }

  /** A fake server: `down` rejects every request like a dead network; `status` answers with that HTTP status. */
  const server = () => {
    const state = { down: false, status: 200, calls: [] as Call[] };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (state.down) throw new TypeError("Failed to fetch");
      state.calls.push({ method: init.method ?? "GET", path: url.replace("https://desk.example", ""), body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response("{}", { status: state.status });
    });
    return state;
  };

  const card = (x: number) => ({ id: "hero", kind: "html", title: "Hero", order: 0, url: "/s/hero", rev: 1, frame: { x, y: 0, w: 100, h: 100 } }) as const;

  const liveClient = () => {
    const client = new DeskClient("https://desk.example");
    client.online = true;
    const pending: number[] = [];
    client.onPending = (n) => pending.push(n);
    return { client, pending };
  };

  it("still sends edits after one board read fails", async () => {
    const net = server();
    const client = new DeskClient("https://desk.example");
    await client.loadBoard();
    net.status = 503;
    expect((await client.loadBoard()).live).toBe(false);
    net.status = 200;
    await client.patchFrame(card(10), 0);
    expect(net.calls.at(-1)).toMatchObject({ method: "PATCH", path: "/v1/cards/hero/frame", body: { x: 10 } });
  });

  it("holds edits made during an outage and delivers them, in order, once the server answers again", async () => {
    vi.useFakeTimers();
    const net = server();
    const { client, pending } = liveClient();
    net.down = true;
    const first = client.patchFrame(card(10), 0);
    await vi.advanceTimersByTimeAsync(0);
    const second = client.patchFrame(card(20), 0);
    const saved = client.saveCanvas(JSON.stringify({ ink: [], frames: [] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toEqual([1, 2, 3]);
    expect(net.calls).toEqual([]);

    net.down = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toEqual({});
    expect(await second).toEqual({});
    expect(await saved).toBe(true);
    expect(net.calls.map((c) => [c.method, c.path, (c.body as { x?: number }).x])).toEqual([
      ["PATCH", "/v1/cards/hero/frame", 10],
      ["PATCH", "/v1/cards/hero/frame", 20],
      ["PUT", "/v1/board/canvas", undefined],
    ]);
    expect(pending.at(-1)).toBe(0);
  });

  /** Holds every request until `answer` settles it. */
  const heldServer = () => {
    const sent: { readonly body: Record<string, unknown>; readonly answer: (reply: Response | Error) => void }[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      new Promise((resolve, reject) => {
        sent.push({
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
          answer: (reply) => (reply instanceof Error ? reject(reply) : resolve(reply)),
        });
      }));
    return sent;
  };

  it("sends a card's quick moves one at a time and skips the ones a newer move replaced", async () => {
    vi.useFakeTimers();
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(card(10), 0);
    const replaced = client.patchFrame(card(20), 0);
    const newest = client.patchFrame(card(30), 0);
    const other = client.patchFrame({ ...card(5), id: "other" }, 0);
    expect(sent.map((request) => request.body.x)).toEqual([10, 5]);
    sent[1]?.answer(Response.json({}));
    await other;
    sent[0]?.answer(Response.json({}));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((request) => request.body.x)).toEqual([10, 5, 30]);
    sent[2]?.answer(Response.json({ seq: 3 }));
    expect(await Promise.all([replaced, newest])).toEqual([{ seq: 3 }, { seq: 3 }]);
  });

  it("keeps a move when the same card is restacked before the move fails", async () => {
    vi.useFakeTimers();
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(card(10), 0);
    void client.patchFrame(card(10), 4, false);
    sent[0]?.answer(new TypeError("Failed to fetch"));
    await vi.advanceTimersByTimeAsync(2000);
    sent[1]?.answer(Response.json({}));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.slice(1).map((request) => request.body)).toEqual([{ x: 10, y: 0, w: 100, h: 100, zIndex: 0 }, { zIndex: 4 }]);
  });

  it("sends a waiting move at once when the page closes", () => {
    const sent = heldServer();
    const { client } = liveClient();
    void client.patchFrame(card(10), 0);
    void client.patchFrame(card(20), 0);
    client.flushFrames();
    expect(sent.map((request) => request.body.x)).toEqual([10, 20]);
  });

  it("keeps retrying by itself while the outage lasts", async () => {
    vi.useFakeTimers();
    const net = server();
    const { client, pending } = liveClient();
    net.down = true;
    const moved = client.patchFrame(card(10), 0);
    await vi.advanceTimersByTimeAsync(7000);
    expect(pending.at(-1)).toBe(1);
    net.down = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(await moved).toEqual({});
    expect(net.calls).toHaveLength(1);
  });

  it("queues a write behind the outbox even when the network is back, so the newer edit lands last", async () => {
    vi.useFakeTimers();
    const net = server();
    const { client } = liveClient();
    net.down = true;
    void client.patchFrame(card(10), 0);
    await vi.advanceTimersByTimeAsync(0);
    net.down = false;
    const newer = client.patchFrame(card(99), 0);
    await vi.advanceTimersByTimeAsync(2000);
    await newer;
    expect(net.calls.map((c) => (c.body as { x: number }).x)).toEqual([10, 99]);
  });

  it("replays the outbox when the stream reopens, before the reconnect catch-up runs", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const net = server();
    const { client } = liveClient();
    const order: string[] = [];
    const stop = client.subscribe(0, () => undefined, () => undefined, () => order.push(`reconnect after ${net.calls.length} writes`));
    const es = FakeEventSource.opened[0]!;
    es.onopen?.();
    net.down = true;
    es.onerror?.();
    void client.patchFrame(card(10), 0);
    void client.deleteCard("old");
    await vi.advanceTimersByTimeAsync(0);
    net.down = false;
    es.onopen?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["reconnect after 2 writes"]);
    expect(net.calls.map((c) => c.method)).toEqual(["PATCH", "DELETE"]);
    stop();
  });

  it("treats a gateway error as unreachable but drops a write the server itself refuses", async () => {
    vi.useFakeTimers();
    const net = server();
    const { client, pending } = liveClient();
    net.status = 503;
    const held = client.patchFrame(card(10), 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toEqual([1]);
    net.status = 409;
    await vi.advanceTimersByTimeAsync(2000);
    expect(await held).toBeNull();
    expect(pending.at(-1)).toBe(0);
    expect(await client.patchFrame(card(11), 0)).toBeNull();
    expect(pending.at(-1)).toBe(0);
  });

  it("never replays creates or other keyed writes: they fail at once and report it", async () => {
    const net = server();
    const { client, pending } = liveClient();
    net.down = true;
    expect(await client.createCard("new", { kind: "md", title: "New", content: "", frame: { x: 0, y: 0, w: 1, h: 1 } }, 0)).toBe(false);
    expect(await client.forkCard("hero")).toBeNull();
    expect(pending).toEqual([]);
  });

  it("does not replay a stale failure over a later write to the same resource", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const hung: Array<() => void> = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const { palette } = JSON.parse(String(init.body)) as { palette: string };
      if (palette === "night") return new Promise((_resolve, reject) => hung.push(() => reject(new TypeError("Failed to fetch"))));
      calls.push(palette);
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const { client, pending } = liveClient();
    const slow = client.setPalette("night");
    await client.setPalette("light");
    for (const fail of hung) fail();
    await slow;
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(["light"]);
    expect(pending).toEqual([]);
  });

  it("stops accepting writes once the outbox is full, so an endless outage cannot grow it forever", async () => {
    vi.useFakeTimers();
    const net = server();
    const { client, pending } = liveClient();
    net.down = true;
    for (let i = 0; i < 200; i++) void client.patchAutoFitHeight(`c${i}`, i);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending.at(-1)).toBe(200);
    expect(await client.patchAutoFitHeight("one-too-many", 1)).toBeNull();
    expect(pending.at(-1)).toBe(200);
  });
});
