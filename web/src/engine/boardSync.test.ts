import { describe, expect, it } from "vitest";
import { applyEvent, edgeWire, normalizeBoard, oldestFirst, parseStreamMessage, removeCards, toMark, toXPost } from "./boardSync";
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
  it("reads typed X media (https only) and picked elements from marks", () => {
    const post = toXPost({
      url: "https://x.com/a/status/1",
      text: "t",
      media: [
        { type: "video", url: "https://video.twimg.com/v.mp4", poster: "https://pbs.twimg.com/v.jpg" },
        { type: "video", url: "https://video.twimg.com/w.mp4", poster: "data:image/png;base64,x" },
        { type: "photo", url: "https://pbs.twimg.com/p.jpg" },
        { type: "photo", url: "javascript:alert(1)" },
        { type: "gif", url: "https://video.twimg.com/g.mp4" },
      ],
    });
    expect(post?.media).toEqual([
      { type: "video", url: "https://video.twimg.com/v.mp4", poster: "https://pbs.twimg.com/v.jpg" },
      { type: "video", url: "https://video.twimg.com/w.mp4" },
      { type: "photo", url: "https://pbs.twimg.com/p.jpg" },
    ]);
    expect(toXPost({ url: "u", text: "t" })).not.toHaveProperty("media");
    const element = { selector: "main > p", tag: "p", textSnippet: "x", outerHtmlSnippet: "<p>x</p>" };
    expect(toMark({ id: "m1", text: "", target: { cardId: "hero", x: 0, y: 0, w: 1, h: 1, element } })?.element).toEqual(element);
    expect(toMark({ id: "m1", text: "", target: { cardId: "hero", element: { selector: "" } } })).not.toHaveProperty("element");
  });

  it("normalizes boardListView into a local board", () => {
    const { board, palette } = normalizeBoard(wire);
    expect(palette).toBe("black");
    expect(board.cards.every((c) => c.order.length > 0)).toBe(true);
    expect(board.edges).toEqual([{ id: "brief->hero", from: "brief", to: "hero" }]);
    expect(board.ink[0]?.markId).toBe("m1");
  });

  it("reads server sticky notes: card-anchored offsets, free-floating world positions, and tone", () => {
    const anchored = toMark({ id: "m3", text: "hi", tone: "butter", target: { cardId: "hero", x: 10, y: 20, w: 300, h: 200 }, anchor: { x: 334, y: 28 } });
    expect(anchored).toMatchObject({ id: "m3", label: "#m3", cardId: "hero", note: { text: "hi", dx: 24, dy: 8, tone: "butter" } });
    const free = toMark({ id: "m4", text: "loose", tone: "neon", target: { cardId: null, x: 5, y: 6, w: 0, h: 0 }, anchor: { x: 5, y: 6 } });
    expect(free).toEqual({ id: "m4", label: "#m4", cardId: null, status: "open", note: { text: "loose", dx: 5, dy: 6 } });
    expect(toMark({ id: "m5", cardId: "", note: { text: "x", dx: 1, dy: 2 } })?.cardId).toBeNull();
    expect(toMark({ markId: "m6" })).toBeNull();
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

  it("orders newest-first history oldest → newest so the last revision is the latest", () => {
    const revs = [
      { label: "v3", sha: "c" },
      { label: "v2", sha: "b" },
      { label: "v1", sha: "a" },
    ];
    expect(oldestFirst(revs).map((r) => r.label)).toEqual(["v1", "v2", "v3"]);
    expect(oldestFirst([{ label: "b", sha: "2" }, { label: "a", sha: "1" }]).map((r) => r.sha)).toEqual(["1", "2"]);
  });

  it("removes cards with every edge touching them", () => {
    const { board } = normalizeBoard(wire);
    const next = removeCards(board, new Set(["hero"]));
    expect(next.cards.map((c) => c.id)).toEqual(["brief"]);
    expect(next.edges).toEqual([]);
    expect(removeCards(next, new Set(["ghost"]))).toBe(next);
  });

  it("reads X media, the full article body, and only same-origin /a/ snapshots", () => {
    const post = toXPost({
      url: "https://x.com/a/status/1",
      authorHandle: "a",
      text: "hi",
      articleTitle: "Essay",
      articleMarkdown: "# Essay\n\nBody",
      mediaUrls: ["https://pbs.twimg.com/1.jpg", "javascript:alert(1)", 4],
      snapshotUrl: "/a/x-1.png",
      snapshotWidth: 598,
      snapshotHeight: 860,
    });
    expect(post).toMatchObject({
      article: { title: "Essay", markdown: "# Essay\n\nBody" },
      mediaUrls: ["https://pbs.twimg.com/1.jpg"],
      snapshot: { url: "/a/x-1.png", width: 598, height: 860 },
    });
    expect(toXPost({ snapshotUrl: "https://evil.example/x.png", snapshotWidth: 1, snapshotHeight: 1 })?.snapshot).toBeUndefined();
    const article = toXPost({ text: "https://x.com/i/article/123", articleTitle: "T", articleMarkdown: "Intro **bold**\n\n# Head\n\n- [link](https://a.b) item" });
    expect(article?.text).toBe("");
    expect(article?.article?.excerpt).toBe("Intro bold Head link item");
  });
});

describe("edge look over the wire", () => {
  it("parses style, routing, color, and bend, dropping invalid fields", () => {
    const { board } = normalizeBoard({
      edges: [
        { from: "a", to: "b", style: "sketchy", routing: "elbow", color: "#2f3cff", bend: { dx: 4, dy: -6 } },
        { from: "c", to: "d", style: "wobbly", routing: "zigzag", color: "red", bend: { dx: "x", dy: 1 } },
      ],
    });
    expect(board.edges).toEqual([
      { id: "a->b", from: "a", to: "b", style: "sketchy", routing: "elbow", color: "#2f3cff", bend: { x: 4, y: -6 } },
      { id: "c->d", from: "c", to: "d" },
    ]);
  });

  it("round-trips through edgeWire as {dx, dy} and omits unset fields", () => {
    expect(edgeWire({ id: "a->b", from: "a", to: "b" })).toEqual({ from: "a", to: "b" });
    const styled = { id: "a->b", from: "a", to: "b", style: "smooth", routing: "curved", color: "#f43f5e", bend: { x: 1.234, y: -5 } } as const;
    expect(edgeWire(styled)).toEqual({ from: "a", to: "b", style: "smooth", routing: "curved", color: "#f43f5e", bend: { dx: 1.23, dy: -5 } });
    expect(normalizeBoard({ edges: [edgeWire(styled)] }).board.edges[0]?.bend).toEqual({ x: 1.23, y: -5 });
  });
});
