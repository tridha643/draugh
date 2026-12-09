// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEngine, setEngine } from "../host";
import { DeskClient, type DeskEvent } from "./boardSync";

class FakeSocket {
  static opened: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.opened.push(this);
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
    const first = FakeSocket.opened[0];
    expect(first?.url).toBe("wss://desk.example/u/tri/v1/ws?since=3&board=side");
    first?.onopen?.();
    first?.onmessage?.({ data: JSON.stringify({ seq: 7, type: "card.written", cardId: "a" }) });
    first?.onmessage?.({ data: "not json" });
    expect(events).toEqual([{ seq: 7, type: "card.written", data: { seq: 7, type: "card.written", cardId: "a" } }]);
    expect(statuses).toEqual(["connecting", "live"]);

    first?.onclose?.();
    vi.advanceTimersByTime(1000);
    const second = FakeSocket.opened[1];
    expect(second?.url).toBe("wss://desk.example/u/tri/v1/ws?since=7&board=side");
    second?.onopen?.();
    expect(onReconnect).toHaveBeenCalled();

    stop();
    expect(second?.closed).toBe(true);
    second?.onclose?.();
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
    first.onopen?.();
    expect(onReconnect).not.toHaveBeenCalled();
    first.onmessage?.({ type: "card.written", data: JSON.stringify({ cardId: "a" }), lastEventId: "7" });
    first.onmessage?.({ type: "message", data: "not json", lastEventId: "" });
    expect(events).toEqual([{ seq: 7, type: "card.written", data: { cardId: "a" } }]);

    first.onerror?.();
    expect(statuses).toEqual(["connecting", "live", "connecting"]);
    vi.advanceTimersByTime(10_000);
    expect(FakeEventSource.opened).toHaveLength(1);
    first.onopen?.();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    first.readyState = FakeEventSource.CLOSED;
    first.onerror?.();
    vi.advanceTimersByTime(999);
    expect(FakeEventSource.opened).toHaveLength(1);
    vi.advanceTimersByTime(1);
    const second = FakeEventSource.opened[1]!;
    expect(second.url).toBe("https://desk.example/v1/stream?since=7&board=side");
    first.onopen?.();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    second.readyState = FakeEventSource.CLOSED;
    second.onerror?.();
    vi.advanceTimersByTime(1999);
    expect(FakeEventSource.opened).toHaveLength(2);
    vi.advanceTimersByTime(1);
    const third = FakeEventSource.opened[2]!;
    third.onopen?.();
    expect(onReconnect).toHaveBeenCalledTimes(2);
    expect(client.online).toBe(true);

    third.readyState = FakeEventSource.CLOSED;
    third.onerror?.();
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
