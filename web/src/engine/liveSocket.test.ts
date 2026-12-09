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

afterEach(() => {
  FakeSocket.opened = [];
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
});
