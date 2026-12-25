// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEngine, setEngine } from "../../host";
import { DeskClient } from "./deskClient";
import { linkStatus } from "./liveFeed";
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
    const offline = await client.loadBoard();
    expect(offline.live).toBe(false);
    expect(offline.board.cards.map((card) => card.id)).toContain("hero");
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

});
