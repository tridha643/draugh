import { describe, expect, it } from "vitest";
import { applyEvent, normalizeBoard, parseStreamMessage } from "./boardSync";
import { parseXUrl } from "../primitives/XPostCard";

const wire = {
  seq: 4,
  palette: "black",
  cards: [
    { id: "hero", kind: "html", title: "hero.html", rev: 3, frame: { x: 10, y: 20, w: 300, h: 200 } },
    { id: "brief", kind: "md", rev: 1, frame: { x: 400, y: 20, w: 200, h: 200 } },
  ],
  links: [{ from: "brief", to: "hero" }],
  marks: [{ id: "m1", cardId: "hero", status: "open", note: { text: "tighten", dx: 10, dy: 5 }, shapes: [{ id: "s1", kind: "rect", seed: 3, x1: 0, y1: 0, x2: 10, y2: 10 }] }],
};

describe("boardSync", () => {
  it("normalizes boardListView into a local board", () => {
    const { board, palette } = normalizeBoard(wire);
    expect(palette).toBe("black");
    expect(board.cards.every((c) => c.order.length > 0)).toBe(true);
    expect(board.edges).toEqual([{ id: "brief->hero", from: "brief", to: "hero" }]);
    expect(board.ink[0]?.markId).toBe("m1");
  });

  it("skips x/y for a card being dragged but keeps w/h", () => {
    const { board } = normalizeBoard(wire);
    const ev = { seq: 5, type: "card.frame", data: { cardId: "hero", frame: { x: 999, y: 999, w: 320 } } };
    const dragged = applyEvent(board, ev, new Set(["hero"]));
    expect(dragged?.cards[0]?.frame).toEqual({ x: 10, y: 20, w: 320, h: 200 });
    const free = applyEvent(board, ev, new Set());
    expect(free?.cards[0]?.frame.x).toBe(999);
    expect(free?.seq).toBe(5);
  });

  it("ignores stale events and asks for a reload on unknown ones", () => {
    const { board } = normalizeBoard(wire);
    expect(applyEvent(board, { seq: 3, type: "card.frame", data: {} }, new Set())).toBe(board);
    expect(applyEvent(board, { seq: 9, type: "mystery", data: {} }, new Set())).toBeNull();
  });

  it("parses SSE payloads", () => {
    expect(parseStreamMessage("message", '{"type":"mark.created","seq":7,"data":{"id":"m2"}}', "")).toEqual({ seq: 7, type: "mark.created", data: { id: "m2" } });
    expect(parseStreamMessage("card.updated", '{"id":"x"}', "12")?.seq).toBe(12);
    expect(parseStreamMessage("message", "nope", "")).toBeNull();
  });

  it("recognizes pasted X links", () => {
    expect(parseXUrl("https://twitter.com/jack/status/20")).toBeNull();
    expect(parseXUrl(" https://twitter.com/someone/status/1874402211?s=20 ")).toBe("https://x.com/someone/status/1874402211");
    expect(parseXUrl("https://x.com/i/article/1874402211")).toBe("https://x.com/i/article/1874402211");
    expect(parseXUrl("https://example.com/status/123456")).toBeNull();
  });
});
