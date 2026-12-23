import { afterEach, describe, expect, it, vi } from "vitest";
import { applyEvent, removeCards } from "./applyDeskEvent";
import { boardRefresh, changedIncomingEdges } from "./boardRefresh";
import { canvasKey, sameCanvas } from "./canvasChanges";
import { isAgentEvent, parseStreamMessage } from "./deskEvents";
import { mergeServerBoard } from "./boardMerge";
import { EMPTY_REMOTE_REBASE, recordRemoteBoardDiff, recordRemoteRefresh } from "./remoteEpochs";
import { reconcileBoard } from "./boardRebase";
import { boardPath, cardBoard, cardMarkdownUrl, cardPngUrl, cardRawUrl, sandboxUrl } from "./cardUrls";
import { DeskClient } from "./deskClient";
import { oldestFirst } from "./cardRevisions";
import { isCommitSha } from "../../../../src/domain/identifiers";
import { edgeWire } from "./edgeDecode";
import { normalizeBoard } from "./boardDecode";
import { toInkShape, toPrimitive } from "./inkDecode";
import { toCard, toImage } from "./cardDecode";
import { toMark } from "./markDecode";
import { toXPost } from "./xPostDecode";
import { stackRanks } from "../cardMoves";
import { parseXUrl, xUrlHandle } from "../xUrl";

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

describe("board reads, events and merges", () => {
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
    const styled = { ...element, styles: { fontFamily: "Instrument Sans", padding: "12px" }, rect: { x: 1, y: 2, w: 3, h: 4 } };
    expect(toMark({ id: "m1", text: "", target: { cardId: "hero", x: 0, y: 0, w: 1, h: 1, element: styled } })?.element).toEqual(styled);
  });

  it("normalizes boardListView into a local board", () => {
    const { board, palette } = normalizeBoard(wire);
    expect(palette).toBe("black");
    expect(board.cards.map((c) => c.order)).toEqual(board.cards.map((_, i) => i));
    expect(board.edges).toEqual([{ id: "brief->hero", from: "brief", to: "hero" }]);
    expect(board.ink[0]?.markId).toBe("m1");
  });

  it("keeps a card's heightMode from the wire and through frame events, dropping unknown modes", () => {
    const { board } = normalizeBoard({
      cards: [
        { id: "auto", frame: { x: 0, y: 0, w: 560, h: 200, heightMode: "auto" } },
        { id: "legacy", frame: { x: 0, y: 0, w: 10, h: 10 } },
        { id: "odd", frame: { x: 0, y: 0, w: 10, h: 10, heightMode: "stretchy" } },
      ],
    });
    expect(board.cards.map((c) => c.frame.heightMode)).toEqual(["auto", undefined, undefined]);
    const moved = applyEvent(board, { seq: 2, type: "card.placed", data: { cardId: "auto", h: 320 } }, new Set());
    expect(moved?.cards[0]?.frame).toEqual({ x: 0, y: 0, w: 560, h: 320, heightMode: "auto" });
    const locked = applyEvent(board, { seq: 3, type: "card.placed", data: { cardId: "auto", h: 300, heightMode: "fixed" } }, new Set());
    expect(locked?.cards[0]?.frame.heightMode).toBe("fixed");
  });

  it("stacks cards by the wire's integer zIndex, stable for ties", () => {
    const at = (id: string, zIndex?: number) => ({ id, frame: { x: 0, y: 0, w: 10, h: 10, ...(zIndex === undefined ? {} : { zIndex }) } });
    const { board } = normalizeBoard({ cards: [at("top", 5), at("low", 0), at("mid", 2), at("tie", 2), at("bare")] });
    const ranks = stackRanks(board.cards);
    expect(["low", "bare", "mid", "tie", "top"].map((id) => ranks.get(id))).toEqual([1, 2, 3, 4, 5]);
  });

  it("stacks a card new to this browser on top and keeps a known card's local order", () => {
    const { board } = normalizeBoard(wire);
    const created = applyEvent(board, { seq: 5, type: "card.created", data: { card: { id: "fresh", frame: { x: 0, y: 0, w: 10, h: 10, zIndex: 0 } } } }, new Set());
    expect(created?.cards.map((c) => [c.id, c.order])).toEqual([["hero", 0], ["brief", 1], ["fresh", 2]]);
    const updated = applyEvent(created!, { seq: 6, type: "card.updated", data: { card: { id: "hero", rev: 4, frame: { zIndex: 9 } } } }, new Set());
    expect(updated?.cards.map((c) => [c.id, c.order])).toEqual([["hero", 0], ["brief", 1], ["fresh", 2]]);
    const first = applyEvent({ ...board, cards: [] }, { seq: 5, type: "card.created", data: { card: { id: "only" } } }, new Set());
    expect(first?.cards.map((c) => c.order)).toEqual([0]);
  });

  it("parses persisted ink and frames with every field, dropping malformed entries and legacy duplicates", () => {
    const arrow = {
      id: "a1",
      kind: "arrow",
      seed: 2,
      x1: 0,
      y1: 0,
      x2: 9,
      y2: 9,
      curve: { x: 4, y: 1 },
      routing: "elbow",
      strokeStyle: "smooth",
      fillStyle: "solid",
      rotation: 0.5,
      color: "#2f3cff",
      strokeWidth: 7,
      opacity: 0.5,
      markId: "m1",
      cardId: "hero",
    };
    const stroke = { id: "s1", kind: "stroke", seed: 1, points: [[1, 2, 0.5]], size: 4 };
    const text = { id: "t1", kind: "text", seed: 3, x: 1, y: 2, text: "Persist me", size: 20 };
    const { board } = normalizeBoard({
      ink: [arrow, stroke, text, { id: "bad", kind: "rect", seed: 1, x1: 0 }, { id: "s2", kind: "stroke", seed: 1, points: [[1, 2]], size: 1 }],
      frames: [{ id: "f1", name: "Sprint 1", x: 0, y: 0, w: 100, h: 50 }, { id: "f2", name: "x" }],
      marks: [{ id: "m1", status: "open", shapes: [{ ...text, text: "stale" }] }],
    });
    expect(board.ink).toEqual([arrow, stroke, text]);
    expect(board.frames).toEqual([{ id: "f1", name: "Sprint 1", x: 0, y: 0, w: 100, h: 50 }]);
    expect(toInkShape({ ...arrow, routing: "zigzag", strokeStyle: 3, curve: { x: 1 } })).not.toHaveProperty("routing");
  });

  it("reads the legacy boolean fill as hachure and lets fillStyle win", () => {
    const rect = { id: "r1", kind: "rect", seed: 1, x1: 0, y1: 0, x2: 9, y2: 9 };
    expect(toInkShape({ ...rect, fill: true })).toEqual({ ...rect, fillStyle: "hachure" });
    expect(toInkShape({ ...rect, fill: true, fillStyle: "solid" })).toEqual({ ...rect, fillStyle: "solid" });
    expect(toInkShape({ ...rect, fill: false })).toEqual(rect);
  });

  it("keeps a known text fontFamily on ink and agent primitives and drops unknown ones", () => {
    const text = { id: "t1", kind: "text", seed: 3, x: 1, y: 2, text: "Hand", size: 20 };
    for (const fontFamily of ["excalidraw", "sans", "mono", "tldraw", "serif"] as const) {
      expect(toInkShape({ ...text, fontFamily })).toEqual({ ...text, fontFamily });
      expect(toPrimitive({ id: "p1", kind: "text", fontFamily })).toMatchObject({ fontFamily });
    }
    expect(toInkShape({ ...text, fontFamily: "comic" })).toEqual(text);
    expect(toInkShape({ ...text, fontFamily: 3 })).not.toHaveProperty("fontFamily");
    expect(toPrimitive({ id: "p1", kind: "text", fontFamily: "unknown" })).not.toHaveProperty("fontFamily");
    expect(normalizeBoard({ ink: [{ ...text, fontFamily: "mono" }] }).board.ink).toEqual([{ ...text, fontFamily: "mono" }]);
  });

  it("round-trips arrow endpoint bindings and drops malformed ones", () => {
    const bound = {
      id: "a1",
      kind: "arrow",
      seed: 1,
      x1: 0,
      y1: 0,
      x2: 10,
      y2: 0,
      startBinding: { targetKind: "card", targetId: "hero", anchor: "e" },
      endBinding: { targetKind: "shape", targetId: "r1", anchor: "nw" },
    };
    expect(toInkShape(bound)).toEqual(bound);
    expect(toInkShape(JSON.parse(JSON.stringify(toInkShape(bound))))).toEqual(bound);
    for (const bad of [{ targetKind: "edge", targetId: "x", anchor: "n" }, { targetKind: "frame", targetId: "", anchor: "n" }, { targetKind: "frame", targetId: "f", anchor: "up" }, "card:hero"]) {
      const shape = toInkShape({ ...bound, startBinding: bad, endBinding: bad });
      expect(shape).not.toHaveProperty("startBinding");
      expect(shape).not.toHaveProperty("endBinding");
    }
  });

  it("replays updates and deletions without erasing earlier local frame and edge states", () => {
    const frame = { id: "group", name: "Group", x: 10, y: 20, w: 100, h: 100 };
    const removed = { ...frame, id: "removed" };
    const changed = { ...frame, id: "changed" };
    const base = normalizeBoard({ ...wire, frames: [frame, removed, changed] }).board;
    const server = { ...base, frames: [frame, { ...changed, x: 99 }] };
    const earlier = { ...base, frames: [{ ...frame, x: 5 }, removed, changed], edges: [] };
    const refresh = boardRefresh(base, base, server, false, new Set(), new Set());
    expect(refresh(earlier).frames).toEqual([{ ...frame, x: 5 }, { ...changed, x: 99 }]);
    expect(refresh(earlier).edges).toEqual([]);
    expect(refresh(base).frames).toEqual(server.frames);
    const unlinked = boardRefresh(base, base, { ...server, edges: [] }, false, new Set(), new Set());
    expect(unlinked({ ...base }).edges).toEqual([]);
  });

  it("keeps local canvas over a stale or echoed refresh and takes a remote one, preserving drags and stack order", () => {
    const local = normalizeBoard({
      cards: [{ id: "a", frame: { x: 0, y: 0, w: 10, h: 10, zIndex: 0 } }, { id: "b", frame: { x: 50, y: 0, w: 10, h: 10, zIndex: 1 } }],
      ink: [{ id: "t1", kind: "text", seed: 1, x: 0, y: 0, text: "mine", size: 16 }],
    }).board;
    const server = normalizeBoard({
      cards: [{ id: "b", frame: { x: 99, y: 99, w: 10, h: 10, zIndex: 0 } }, { id: "a", frame: { x: 0, y: 0, w: 10, h: 10, zIndex: 1 } }],
      ink: [],
      frames: [{ id: "f1", name: "Frame 1", x: 0, y: 0, w: 1, h: 1 }],
    }).board;
    const kept = mergeServerBoard(local, server, new Set(["b"]), "local");
    expect(kept.ink).toBe(local.ink);
    expect(kept.frames).toBe(local.frames);
    expect(kept.cards.map((c) => c.id)).toEqual(["a", "b"]);
    expect(kept.cards[1]?.frame).toMatchObject({ x: 50, y: 0 });
    expect(stackRanks(kept.cards).get("a")).toBe(2);
    const taken = mergeServerBoard(local, server, new Set(), "server");
    expect(taken.ink).toEqual([]);
    expect(taken.frames).toEqual(server.frames);
  });

  it("takes the server Card when only its transient status differs", () => {
    const server = normalizeBoard({ cards: [{ id: "x-pending-plan", kind: "x-post" }] }).board;
    const local = { ...server, cards: [{ ...server.cards[0]!, transient: true as const }] };
    expect(mergeServerBoard(local, server, new Set()).cards).toEqual(server.cards);
  });

  it("drops removed cards, keeps surviving iframes in place and appends new cards in server order", () => {
    const local = normalizeBoard({ cards: [{ id: "a" }, { id: "gone" }, { id: "b" }] }).board;
    const server = normalizeBoard({ cards: [{ id: "new2" }, { id: "b" }, { id: "new1" }, { id: "a" }] }).board;
    const merged = mergeServerBoard(local, server, new Set());
    expect(merged.cards.map((card) => card.id)).toEqual(["a", "b", "new2", "new1"]);
    expect(merged.cards.map((card) => card.order)).toEqual([3, 1, 0, 2]);
    expect(mergeServerBoard(merged, server, new Set()).cards).toBe(merged.cards);
  });

  it("fingerprints canvases identically for a local board and its server round-trip", () => {
    const rect = { id: "r1", seed: 1, kind: "rect" as const, y2: 4, x1: 0, y1: 0, x2: 4, color: "#000000" };
    const local = { ink: [rect], frames: [] };
    const decoded = normalizeBoard(JSON.parse(JSON.stringify(local))).board;
    expect(canvasKey(decoded)).toBe(canvasKey(local));
    expect(canvasKey({ ink: [{ ...rect, x2: 5 }], frames: [] })).not.toBe(canvasKey(local));
    expect(sameCanvas(decoded, local)).toBe(true);
    expect(sameCanvas({ ink: [{ ...rect, x2: 5 }], frames: [] }, local)).toBe(false);
    const r2 = { ...rect, id: "r2", x1: 10, x2: 20 };
    expect(sameCanvas({ ink: [rect, r2], frames: [] }, { ink: [r2, rect], frames: [] })).toBe(false);
    const arrowA = { id: "a1", seed: 2, kind: "arrow" as const, x1: 0, y1: 0, x2: 10, y2: 10, waypoints: [{ x: 5, y: 2 }] };
    const arrowB = { ...arrowA, waypoints: [{ x: 5, y: 2 }] };
    const arrowC = { ...arrowA, waypoints: [{ x: 5, y: 3 }] };
    expect(sameCanvas({ ink: [arrowA], frames: [] }, { ink: [arrowB], frames: [] })).toBe(true);
    expect(sameCanvas({ ink: [arrowA], frames: [] }, { ink: [arrowC], frames: [] })).toBe(false);
    const textA = { id: "t1", seed: 3, kind: "text" as const, x: 0, y: 0, text: "hi", size: 16, richText: [{ text: "hi", bold: true }] };
    expect(sameCanvas({ ink: [textA], frames: [] }, { ink: [{ ...textA, richText: [{ text: "hi", bold: true }] }], frames: [] })).toBe(true);
    expect(sameCanvas({ ink: [textA], frames: [] }, { ink: [{ ...textA, richText: [{ text: "hi", italic: true }] }], frames: [] })).toBe(false);
  });

  it("preserves board identity on boardRefresh when a dormant snapshot has no remote changes", () => {
    const base = normalizeBoard(wire).board;
    const sameServer = normalizeBoard(wire).board;
    const earlier = { ...base, cards: [{ ...base.cards[0]!, frame: { ...base.cards[0]!.frame, x: 99 } }, base.cards[1]!] };
    const refresh = boardRefresh(base, base, sameServer, true, new Set(), new Set());
    expect(refresh(earlier)).toBe(earlier);
  });

  it("reconciles dormant snapshots from pure-data remote diffs without losing local undo or remote overrides", () => {
    const base = normalizeBoard(wire).board;
    const b0 = { ...base, cards: [{ ...base.cards[0]!, frame: { ...base.cards[0]!.frame, x: 10 } }, base.cards[1]!] };
    const b1 = { ...base, cards: [{ ...base.cards[0]!, frame: { ...base.cards[0]!.frame, x: 100 } }, base.cards[1]!] };
    const b2 = { ...base, cards: [{ ...base.cards[0]!, frame: { ...base.cards[0]!.frame, x: 200 } }, base.cards[1]!] };
    const placed = applyEvent(b2, { seq: 5, type: "card.written", data: { card: { id: "hero", rev: 4, frame: { x: 100, y: 20, w: 300, h: 200 } } } }, new Set())!;
    const remote = recordRemoteBoardDiff(EMPTY_REMOTE_REBASE, 1, b2, placed, new Set());
    const rec1 = reconcileBoard(b1, 0, placed, remote);
    const rec0 = reconcileBoard(b0, 0, rec1, remote);
    expect(rec1.cards[0]?.frame.x).toBe(100);
    expect(rec1.cards[0]?.rev).toBe(4);
    expect(rec0.cards[0]?.frame.x).toBe(100);
    expect(rec0.cards[0]?.rev).toBe(4);

    const metaOnly = applyEvent(b2, { seq: 6, type: "card.written", data: { card: { id: "hero", rev: 5 } } }, new Set())!;
    const remoteMeta = recordRemoteBoardDiff(EMPTY_REMOTE_REBASE, 1, b2, metaOnly, new Set());
    const rec0Meta = reconcileBoard(b0, 0, metaOnly, remoteMeta);
    expect(rec0Meta.cards[0]?.frame.x).toBe(10);
    expect(rec0Meta.cards[0]?.rev).toBe(5);
    expect(rec0Meta.ink).toBe(b0.ink);

    const serverWithInk = { ...b2, seq: 7, ink: [...b2.ink, { id: "agent-rect", seed: 9, kind: "rect" as const, x1: 0, y1: 0, x2: 50, y2: 50 }] };
    const mergedPresent = mergeServerBoard(b2, serverWithInk, new Set(), "server", new Set());
    const remoteRef = recordRemoteRefresh(EMPTY_REMOTE_REBASE, 1, b2, b2, serverWithInk, mergedPresent, false, new Set());
    const rec0Ref = reconcileBoard(b0, 0, mergedPresent, remoteRef);
    expect(rec0Ref.ink.map((s) => s.id)).toEqual(["s1", "agent-rect"]);
    expect(rec0Ref.cards[0]?.frame.x).toBe(10);
  });

  it("lists the target cards whose inbound edges an undo or redo changed", () => {
    const { board } = normalizeBoard({ cards: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [{ from: "a", to: "b" }, { from: "a", to: "c" }] });
    expect(changedIncomingEdges(board, board)).toEqual(new Map());
    const restyled = { ...board, edges: board.edges.map((e) => (e.to === "b" ? { ...e, routing: "elbow" as const } : e)) };
    expect(changedIncomingEdges(board, restyled)).toEqual(new Map([["b", [restyled.edges[0]]]]));
    const gone = { ...restyled, cards: restyled.cards.filter((c) => c.id !== "c"), edges: restyled.edges.filter((e) => e.to !== "c") };
    expect(changedIncomingEdges(restyled, gone)).toEqual(new Map());
    expect(changedIncomingEdges(restyled, { ...restyled, edges: [] })).toEqual(new Map([["b", []], ["c", []]]));
  });

  it("compares inbound edges in wire order and at wire precision", () => {
    const { board } = normalizeBoard({ cards: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    const first = { id: "1", from: "a", to: "c", bend: { x: 1, y: 2 } };
    const second = { id: "2", from: "b", to: "c" };
    const linked = { ...board, edges: [first, second] };
    const rounded = { ...first, id: "local", bend: { x: 1.001, y: 2 } };
    expect(changedIncomingEdges(linked, { ...board, edges: [rounded, second] })).toEqual(new Map());
    expect(changedIncomingEdges(board, linked)).toEqual(new Map([["c", [first, second]]]));
    expect(changedIncomingEdges(linked, { ...board, edges: [second, first] })).toEqual(new Map([["c", [second, first]]]));
  });

  it("reads server sticky notes: card-anchored offsets, free-floating world positions, and tone", () => {
    const anchored = toMark({ id: "m3", text: "hi", tone: "butter", target: { cardId: "hero", x: 10, y: 20, w: 300, h: 200 }, anchor: { x: 334, y: 28 } });
    expect(anchored).toMatchObject({ id: "m3", label: "#m3", cardId: "hero", note: { text: "hi", dx: 24, dy: 8, tone: "butter" } });
    const free = toMark({ id: "m4", text: "loose", tone: "neon", target: { cardId: null, x: 5, y: 6, w: 0, h: 0 }, anchor: { x: 5, y: 6 } });
    expect(free).toEqual({ id: "m4", label: "#m4", cardId: null, status: "open", note: { text: "loose", dx: 5, dy: 6 } });
    expect(toMark({ id: "m5", cardId: "", note: { text: "x", dx: 1, dy: 2 } })?.cardId).toBeNull();
    expect(toMark({ markId: "m6" })).toBeNull();
  });

  it("clears a pinned note's ref when the server's copy is detached", () => {
    const { board } = normalizeBoard(wire);
    const note = { id: "m9", text: "hi", anchor: { x: 1, y: 2 } };
    const event = (seq: number, cardId: string | null) => ({ seq, type: "mark.updated", data: { mark: { ...note, target: { cardId, x: 0, y: 0, w: 0, h: 0 } } } });
    const pinned = applyEvent(board, event(5, "hero"), new Set())!;
    const refOf = (b: typeof board | null) => b?.marks.find((m) => m.id === "m9")?.targetRef;
    expect(refOf(pinned)).toEqual({ kind: "card", id: "hero" });
    expect(refOf(applyEvent(pinned, event(6, null), new Set()))).toBeUndefined();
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
    expect(xUrlHandle("https://x.com/i/web/status/12345")).toBe("x");
    expect(xUrlHandle("https://x.com/jack/article/12345")).toBe("jack");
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

describe("image content and new card kinds over the wire", () => {
  it("keeps a trimmed caption and drops empty or non-string ones", () => {
    const base = { url: "/a/i.png", alt: "shot", naturalWidth: 10, naturalHeight: 5 };
    expect(toImage({ ...base, caption: "  Login screen " })).toEqual({ ...base, caption: "Login screen" });
    expect(toImage({ ...base, caption: "   " })).toEqual(base);
    expect(toImage({ ...base, caption: 3 })).toEqual(base);
    expect(toImage({ url: "" })).toBeUndefined();
    expect(toImage({ url: "javascript:alert(1)" })).toBeUndefined();
    expect(toImage({ url: "data:text/html,<script>alert(1)</script>" })).toBeUndefined();
    expect(toImage({ url: "file:///etc/passwd" })).toBeUndefined();
    expect(toImage({ url: "//evil.example/x.png" })).toBeUndefined();
    expect(toImage({ url: "https://cdn.example/pic.png" })).toEqual({ url: "https://cdn.example/pic.png", alt: "" });
    expect(toXPost({ author: { handle: "a", avatarUrl: "javascript:alert(1)" } })?.author.avatarUrl).toBeUndefined();
    expect(toXPost({ author: { handle: "a", avatarUrl: "https://pbs.twimg.com/a.jpg" } })?.author.avatarUrl).toBe("https://pbs.twimg.com/a.jpg");
  });

  it("preserves signed ?rt= render tokens in sandboxUrl across remote-origin rewrites", () => {
    vi.stubGlobal("location", { protocol: "https:", hostname: "desk.tail.ts.net", href: "https://desk.tail.ts.net/" });
    try {
      const url = sandboxUrl({ id: "hero", rev: 2, url: "http://127.0.0.1:4243/s/hero?board=side&rt=tok.sig" }, "night", "sha1");
      expect(url).toBe("https://desk.tail.ts.net:4243/s/hero?board=side&palette=night&rev=sha1&rt=tok.sig");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("accepts code, terminal, and json card kinds", () => {
    for (const kind of ["code", "terminal", "json"] as const) expect(toCard({ id: "c", kind })?.kind).toBe(kind);
    expect(toCard({ id: "c", kind: "pdf" })?.kind).toBe("html");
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

describe("sticky-note size over the wire", () => {
  afterEach(() => vi.unstubAllGlobals());

  const captureFetch = (reply: unknown): RequestInit[] => {
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(init);
      return new Response(JSON.stringify(reply), { status: 200 });
    });
    return calls;
  };

  it("reads noteSize from server marks and w/h from local notes, clamped", () => {
    const sized = toMark({ id: "m7", text: "big", noteSize: { w: 340, h: 180 }, target: { cardId: null, x: 5, y: 6, w: 0, h: 0 }, anchor: { x: 5, y: 6 } });
    expect(sized?.note).toEqual({ text: "big", dx: 5, dy: 6, w: 340, h: 180 });
    expect(toMark({ id: "m8", note: { text: "x", dx: 1, dy: 2, w: 9000, h: 10 } })?.note).toEqual({ text: "x", dx: 1, dy: 2, w: 720, h: 64 });
    expect(toMark({ id: "m9", text: "plain", noteSize: { w: "wide" }, target: { cardId: null, x: 0, y: 0, w: 0, h: 0 }, anchor: { x: 0, y: 0 } })?.note).toEqual({
      text: "plain",
      dx: 0,
      dy: 0,
    });
    expect(toMark({ id: "m10", text: "sent", submittedAt: "2026-01-15T12:00:00.000Z" })?.submittedAt).toBe(
      "2026-01-15T12:00:00.000Z",
    );
    expect(toMark({ id: "m11", text: "draft" })?.submittedAt).toBeUndefined();
  });

  it("fetches a card's Markdown from its own board and rejects on a failed export", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return url.includes("missing") ? new Response("nope", { status: 404 }) : new Response("# Plan\n", { status: 200 });
    });
    const client = new DeskClient("http://desk.test");
    expect(await client.cardMarkdown({ id: "plan", url: "http://sandbox.test/s/plan?board=retry-flow" })).toBe("# Plan\n");
    expect(await client.cardMarkdown({ id: "a b" })).toBe("# Plan\n");
    expect(urls).toEqual(["/v1/cards/plan/markdown?board=retry-flow", "/v1/cards/a%20b/markdown"]);
    expect(cardMarkdownUrl({ id: "plan" })).toBe("/v1/cards/plan/markdown");
    await expect(client.cardMarkdown({ id: "missing" })).rejects.toThrow("markdown export → 404");
  });

  it("POSTs a revert with an idempotency key and reports offline or rejected reverts as false", async () => {
    const calls = captureFetch({ id: "hero", rev: 4 });
    const client = new DeskClient("http://desk.test");
    expect(await client.revertCard("hero", "abc1234")).toBe(false);
    expect(calls).toHaveLength(0);
    client.online = true;
    expect(await client.revertCard("hero", "abc1234")).toBe(true);
    const sent = JSON.parse(String(calls[0]?.body)) as Record<string, unknown>;
    expect(calls[0]?.method).toBe("POST");
    expect(sent).toMatchObject({ cardId: "hero", targetSha: "abc1234" });
    expect(String(sent.idempotencyKey).length).toBeGreaterThan(0);
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    expect(await client.revertCard("hero", "abc1234")).toBe(false);
    expect([isCommitSha("abc1234"), isCommitSha("3"), isCommitSha("ABC1234"), isCommitSha("abc1234 ")]).toEqual([true, false, false, false]);
  });

  it("posts and reads a picked revision without any props", async () => {
    const element = { selector: "h1", tag: "h1", textSnippet: "", outerHtmlSnippet: "", view: { rev: 3, props: {} } };
    const calls = captureFetch({ id: "m1", text: "hi", target: { cardId: "hero", element } });
    const client = new DeskClient("http://desk.test");
    client.online = true;
    const mark = { id: "local-1", label: "#1", cardId: "hero", status: "open", element, note: { text: "hi", dx: 40, dy: 50 } } as const;
    const saved = await client.postNote(mark, { x: 1, y: 2, w: 300, h: 200 });
    expect(JSON.parse(String(calls[0]?.body)).target.element).toEqual(element);
    expect(saved?.element?.view).toEqual(element.view);
  });

  it("POSTs noteSize only for resized notes and PATCHes it (null clears), round-tripping through toMark", async () => {
    const reply = { id: "m1", text: "hi", noteSize: { w: 340, h: 180 }, target: { cardId: null, x: 40, y: 50, w: 0, h: 0 }, anchor: { x: 40, y: 50 } };
    const calls = captureFetch(reply);
    const client = new DeskClient("http://desk.test");
    client.online = true;
    const mark = { id: "local-1", label: "#1", cardId: null, status: "open", note: { text: "hi", dx: 40, dy: 50, w: 340, h: 180 } } as const;
    const saved = await client.postNote(mark, null);
    expect(JSON.parse(String(calls[0]?.body))).toMatchObject({ text: "hi", noteSize: { w: 340, h: 180 }, anchor: { x: 40, y: 50 } });
    expect(saved?.note).toEqual(mark.note);
    await client.postNote({ ...mark, note: { text: "hi", dx: 40, dy: 50 } }, null);
    expect("noteSize" in JSON.parse(String(calls[1]?.body))).toBe(false);
    await client.updateNote({ ...mark, id: "m1" }, null, true);
    expect(calls[2]).toMatchObject({ method: "PATCH", keepalive: true });
    expect(JSON.parse(String(calls[2]?.body)).noteSize).toEqual({ w: 340, h: 180 });
    await client.updateNote({ ...mark, id: "m1", note: { text: "hi", dx: 40, dy: 50 } }, null);
    expect(JSON.parse(String(calls[3]?.body)).noteSize).toBeNull();
  });

  it("PATCHes only zIndex on rank-only shifts so stale geometry never overwrites remote moves", async () => {
    const calls = captureFetch({ ok: true });
    const client = new DeskClient("http://desk.test");
    client.online = true;
    const card = normalizeBoard(wire).board.cards[0]!;
    await client.patchFrame({ ...card, frame: { ...card.frame, heightMode: "auto" } }, 3, false);
    expect(JSON.parse(String(calls[0]?.body))).toEqual({ zIndex: 3 });
    await client.patchFrame({ ...card, frame: { ...card.frame, heightMode: "auto" } }, 4, true);
    expect(JSON.parse(String(calls[1]?.body))).toEqual({ x: 10, y: 20, w: 300, h: 200, zIndex: 4, heightMode: "auto" });
  });
});

describe("mark status from agent acks", () => {
  const mark = (status: string, seenBy?: Record<string, string>) => toMark({ id: "m1", text: "", status, ...(seenBy ? { seenBy } : {}) })?.status;

  it("shows an open mark's furthest ack: addressed > working > seen > open", () => {
    expect(mark("open")).toBe("open");
    expect(mark("open", {})).toBe("open");
    expect(mark("open", { "a@vps": "seen" })).toBe("seen");
    expect(mark("open", { "a@vps": "working", "b@vps": "seen" })).toBe("working");
    expect(mark("open", { "a@vps": "seen", "b@vps": "addressed", "c@vps": "working" })).toBe("addressed");
    expect(mark("open", { "a@vps": "bogus" })).toBe("open");
  });

  it("keeps a resolved mark resolved whatever its acks say", () => {
    expect(mark("resolved", { "a@vps": "working" })).toBe("resolved");
  });

  it("reads the replies[] thread from server marks and drops blank or malformed replies", () => {
    const withThread = toMark({
      id: "m1",
      text: "Fix scroll",
      replies: [
        { instance: "t3code@devhost", status: "working", body: "  On it  ", at: "2026-01-01T00:00:00Z" },
        { instance: "t3code@devhost", status: "seen", body: "   " },
        "nope",
        { instance: "", body: "anonymous" },
        { instance: "tri@mac", body: "Also the header" },
      ],
      latestReply: { instance: "ignored@x", body: "superseded by replies[]" },
    });
    expect(withThread?.replies).toEqual([
      { instance: "t3code@devhost", body: "On it", status: "working", at: "2026-01-01T00:00:00Z" },
      { instance: "tri@mac", body: "Also the header" },
    ]);
    expect(toMark({ id: "m2", text: "x", replies: [] })).not.toHaveProperty("replies");
  });

  it("falls back to latestReply for a server without replies[]", () => {
    const withReply = toMark({
      id: "m1",
      text: "x",
      status: "open",
      seenBy: { "t3code@devhost": "addressed" },
      latestReply: { instance: "t3code@devhost", status: "addressed", body: "  Fixed card scroll  " },
    });
    expect(withReply?.status).toBe("addressed");
    expect(withReply?.replies).toEqual([{ instance: "t3code@devhost", body: "Fixed card scroll", status: "addressed" }]);
    expect(toMark({ id: "m2", text: "x", latestReply: { instance: "a@b", body: "   " } })).not.toHaveProperty("replies");
    expect(toMark({ id: "m3", text: "x", latestReply: "nope" })).not.toHaveProperty("replies");
  });
});

describe("board-scoped urls", () => {
  it("adds ?board= (or &board=) for every board but main", () => {
    expect(boardPath("/v1/board", "main")).toBe("/v1/board");
    expect(boardPath("/v1/board", "retry-flow")).toBe("/v1/board?board=retry-flow");
    expect(boardPath("/v1/stream?since=4", "retry-flow")).toBe("/v1/stream?since=4&board=retry-flow");
  });

  it("reads a card's board off its render url and fetches its bytes from that board", () => {
    const side = { id: "hero", rev: 2, url: "http://127.0.0.1:4243/s/hero?board=retry-flow" };
    expect(cardBoard(side)).toBe("retry-flow");
    expect(cardBoard({ url: "http://127.0.0.1:4243/s/hero" })).toBe("main");
    expect(cardBoard({ url: undefined })).toBe("main");
    expect(cardRawUrl(side)).toMatch(/\/v1\/cards\/hero\?raw=1&board=retry-flow$/);
    expect(cardPngUrl({ ...side, pngUrl: undefined })).toMatch(/\/v1\/cards\/hero\?png=1&rev=2&board=retry-flow$/);
  });
});

describe("isAgentEvent & pending note merges", () => {
  it("distinguishes agent SSE events from human echoes using authorKind or instance", () => {
    expect(isAgentEvent({ seq: 1, type: "card.written", data: { authorKind: "agent", instance: "t3code@devhost" } })).toBe(true);
    expect(isAgentEvent({ seq: 2, type: "card.written", data: { authorKind: "human", instance: "tri@mac" } })).toBe(false);
    expect(isAgentEvent({ seq: 3, type: "card.written", data: { instance: "local@loopback" } })).toBe(false);
    expect(isAgentEvent({ seq: 4, type: "card.written", data: { instance: "codex@vps-1" } })).toBe(true);
  });

  it("keeps active local note drafts during server merges while still taking server status and replies", () => {
    const local = normalizeBoard({
      cards: [{ id: "a" }],
      marks: [{ id: "m1", cardId: "a", text: "typing newer draft", status: "open" }],
    }).board;
    const server = normalizeBoard({
      cards: [{ id: "a" }],
      marks: [
        {
          id: "m1",
          cardId: "a",
          text: "older server text",
          status: "open",
          seenBy: { "t3code@devhost": "addressed" },
          latestReply: { instance: "t3code@devhost", status: "addressed", body: "Done", at: "2026-01-01T00:00:00Z" },
        },
      ],
    }).board;
    const merged = mergeServerBoard(local, server, new Set(), "local", new Set(["m1"]));
    expect(merged.marks[0]?.note?.text).toBe("typing newer draft");
    expect(merged.marks[0]?.status).toBe("addressed");
    expect(merged.marks[0]?.replies).toEqual([{ instance: "t3code@devhost", body: "Done", status: "addressed", at: "2026-01-01T00:00:00Z" }]);
  });
});

describe("agent notes and fitted anchors over the wire", () => {
  it("keeps authorKind and author only for agent notes", () => {
    const base = { id: "m1", text: "x", target: { cardId: null, x: 0, y: 0, w: 0, h: 0 }, anchor: { x: 0, y: 0 } };
    expect(toMark({ ...base, authorKind: "agent", author: "codex@vps-1" })).toMatchObject({ authorKind: "agent", author: "codex@vps-1" });
    expect(toMark({ ...base, authorKind: "agent" })).not.toHaveProperty("author");
    expect(toMark({ ...base, authorKind: "human", author: "tri@mac" })).not.toHaveProperty("authorKind");
    expect(toMark({ ...base, authorKind: "human", author: "tri@mac" })).not.toHaveProperty("author");
  });

  it("carries a section anchor's fitPadding through toInkShape", () => {
    const anchor = { selector: "#chart", offsetX: -8, offsetY: -8, fallbackDocX: 0, fallbackDocY: 0 };
    const rect = { id: "r", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 1, y2: 1, cardId: "a" };
    expect(toInkShape({ ...rect, sectionAnchor: { ...anchor, fitPadding: 8 } })).toMatchObject({ sectionAnchor: { fitPadding: 8 } });
    expect(toInkShape({ ...rect, sectionAnchor: { ...anchor, fitPadding: "8" } })?.sectionAnchor).not.toHaveProperty("fitPadding");
  });
});

describe("structural sharing across server merges and SSE patches", () => {
  const sampleWire = (card1Rev = 1, seq = 1) => ({
    seq,
    cards: [
      { id: "c1", kind: "html", title: "One", rev: card1Rev, frame: { x: 0, y: 0, w: 400, h: 300, zIndex: 0 } },
      { id: "c2", kind: "html", title: "Two", rev: 1, frame: { x: 460, y: 0, w: 400, h: 300, zIndex: 1 } },
      { id: "c3", kind: "image", title: "Pic", rev: 1, frame: { x: 920, y: 0, w: 400, h: 300, zIndex: 2 }, image: { url: "/a/pic.png", alt: "pic" } },
    ],
    links: [{ id: "c1->c2", from: "c1", to: "c2", style: "sketchy", routing: "curved" }],
    marks: [
      { id: "m1", cardId: "c1", text: "first", status: "open", anchor: { x: 424, y: 20 }, target: { x: 0, y: 0, w: 400, h: 300 } },
      { id: "m2", cardId: "c2", text: "second", status: "open", anchor: { x: 884, y: 20 }, target: { x: 460, y: 0, w: 400, h: 300 } },
    ],
    ink: [
      { id: "s1", seed: 7, kind: "rect", x1: 10, y1: 10, x2: 110, y2: 90, fillStyle: "hachure" },
      { id: "s2", seed: 8, kind: "stroke", size: 4, points: [[0, 0, 0.5], [10, 10, 0.5]] },
    ],
    frames: [{ id: "f1", name: "Frame 1", x: -20, y: -20, w: 960, h: 360 }],
    primitives: [{ id: "p1", kind: "rect", x: 50, y: 50, w: 100, h: 60, color: "#2f3cff" }],
  });

  it("preserves exact object references for unchanged cards, marks, edges, frames, ink shapes, and primitives on mergeServerBoard", () => {
    const local = normalizeBoard(sampleWire(1, 5)).board;
    const sameServer = normalizeBoard(sampleWire(1, 5)).board;
    expect(mergeServerBoard(local, sameServer, new Set(), "server")).toBe(local);

    const updatedServer = normalizeBoard(sampleWire(2, 6)).board;
    const merged = mergeServerBoard(local, updatedServer, new Set(), "server");
    expect(merged).not.toBe(local);
    expect(merged.cards[0]).not.toBe(local.cards[0]);
    expect(merged.cards[0]?.rev).toBe(2);
    expect(merged.cards[0]?.frame).toBe(local.cards[0]?.frame);
    expect(merged.cards[1]).toBe(local.cards[1]);
    expect(merged.cards[2]).toBe(local.cards[2]);
    expect(merged.marks).toBe(local.marks);
    expect(merged.marks[0]).toBe(local.marks[0]);
    expect(merged.marks[1]).toBe(local.marks[1]);
    expect(merged.edges).toBe(local.edges);
    expect(merged.ink).toBe(local.ink);
    expect(merged.ink[0]).toBe(local.ink[0]);
    expect(merged.ink[1]).toBe(local.ink[1]);
    expect(merged.frames).toBe(local.frames);
    expect(merged.primitives).toBe(local.primitives);
  });

  it("preserves unchanged card references and returns the same board on no-op SSE applyEvent", () => {
    const local = normalizeBoard(sampleWire(1, 5)).board;
    const noop = applyEvent(local, { seq: 5, type: "card.updated", data: { card: { id: "c1", kind: "html", title: "One", rev: 1, frame: { x: 0, y: 0, w: 400, h: 300 } } } }, new Set());
    expect(noop).toBe(local);

    const next = applyEvent(local, { seq: 6, type: "card.updated", data: { card: { id: "c1", kind: "html", title: "One", rev: 2, frame: { x: 0, y: 0, w: 400, h: 300 } } } }, new Set());
    expect(next).not.toBeNull();
    expect(next!.cards[0]?.rev).toBe(2);
    expect(next!.cards[1]).toBe(local.cards[1]);
    expect(next!.cards[2]).toBe(local.cards[2]);
    expect(next!.marks).toBe(local.marks);
    expect(next!.ink).toBe(local.ink);
  });
});
