import { describe, expect, it } from "vitest";
import { DEFAULT_FRAME, FIXED_NOW, cid, iid, makeCard, makeMark } from "../../test/fakes.ts";
import type { BoardState } from "./board.ts";
import { MAX_MARK_TEXT, PART_TEXT_CAP } from "./limits.ts";
import { annotationsView } from "./annotation-views.ts";
import { boardListView, cardWriteView, mcpCardDetailView } from "./views.ts";
import { escapeHtml } from "./html-escape.ts";
import { markSummaryView } from "./mark-views.ts";

const SECRET_BODY = "<main><script>window.secret = 1</script></main>";

describe("domain/views", () => {
  it("escapeHtml escapes every markup-significant character and leaves other text intact", () => {
    expect(escapeHtml(`<a href="x" title='y'>Tom & Jerry</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;Tom &amp; Jerry&lt;/a&gt;",
    );
    expect(escapeHtml("plain text")).toBe("plain text");
  });

  it("cardWriteView never echoes the uploaded body and attaches userFeedback only when given", () => {
    const card = makeCard("hero", { content: SECRET_BODY, rev: 3, seq: 9 });
    const view = cardWriteView(card);
    expect(view).toEqual({
      id: "hero",
      kind: "html",
      title: "hero",
      url: "/v1/cards/hero",
      baseVersion: card.baseVersion,
      rev: 3,
      seq: 9,
      frame: DEFAULT_FRAME,
    });
    expect(JSON.stringify(view)).not.toContain("secret");
    expect("userFeedback" in view).toBe(false);

    const feedback = [markSummaryView(makeMark("m1"))];
    expect(cardWriteView(card, feedback).userFeedback).toEqual(feedback);
    expect(cardWriteView(card, []).userFeedback).toEqual([]);
  });

  it("boardListView drops every card body and summarizes open marks per card", () => {
    const hero = makeCard("hero", { content: SECRET_BODY });
    const notes = makeCard("notes", { kind: "md", content: "# private notes" });
    const board: BoardState = {
      head: "abc1234",
      seq: 12,
      palette: "black",
      cards: [hero, notes],
      marks: [
        makeMark("m1", { target: { cardId: cid("hero"), x: 0, y: 0, w: 1, h: 1 } }),
        makeMark("m2", { target: { cardId: cid("hero"), x: 0, y: 0, w: 1, h: 1 } }),
        makeMark("m3", { status: "resolved", target: { cardId: cid("notes"), x: 0, y: 0, w: 1, h: 1 } }),
        makeMark("m4"),
      ],
      edges: [{ from: cid("notes"), to: cid("hero") }],
      agentPrimitives: [],
      canvasShapes: [{ id: "t1", kind: "text", seed: 1, x: 0, y: 0, text: "hi", size: 16 }],
      canvasFrames: [{ id: "f1", name: "Frame 1", x: 0, y: 0, w: 10, h: 10 }],
    };
    const view = boardListView(board);
    expect(view.cards[0]).not.toHaveProperty("component");
    expect(JSON.stringify(view)).not.toContain("secret");
    expect(JSON.stringify(view)).not.toContain("private notes");
    expect(view.head).toBe("abc1234");
    expect(view.seq).toBe(12);
    expect(view.palette).toBe("black");
    expect(view.edges).toEqual([{ from: "notes", to: "hero" }]);
    expect(view.cards).toEqual([
      {
        id: "hero",
        kind: "html",
        title: "hero",
        url: "/v1/cards/hero",
        frame: DEFAULT_FRAME,
        baseVersion: hero.baseVersion,
        rev: 1,
        seq: 1,
        openMarks: 2,
      },
      {
        id: "notes",
        kind: "md",
        title: "notes",
        url: "/v1/cards/notes",
        frame: DEFAULT_FRAME,
        baseVersion: notes.baseVersion,
        rev: 1,
        seq: 1,
        openMarks: 0,
      },
    ]);
    expect(view.openMarks.map((m) => m.id)).toEqual(["m1", "m2", "m4"]);
    expect(view.ink).toBe(board.canvasShapes);
    expect(view.frames).toBe(board.canvasFrames);
  });

  it("mcpCardDetailView caps content at PART_TEXT_CAP unless raw is requested", () => {
    const short = makeCard("short", { content: "hello" });
    expect(mcpCardDetailView(short, {})).toEqual({
      id: "short",
      kind: "html",
      title: "short",
      frame: DEFAULT_FRAME,
      baseVersion: short.baseVersion,
      rev: 1,
      seq: 1,
      content: "hello",
      truncated: false,
      totalBytes: 5,
      rawUrl: "/v1/cards/short?raw=1",
    });

    const exact = makeCard("exact", { content: "a".repeat(PART_TEXT_CAP) });
    expect(mcpCardDetailView(exact, {}).truncated).toBe(false);

    const big = makeCard("big", { content: `${"é".repeat(PART_TEXT_CAP)}tail` });
    const capped = mcpCardDetailView(big, { raw: false });
    expect(capped.truncated).toBe(true);
    expect(capped.content).toHaveLength(PART_TEXT_CAP);
    expect(capped.totalBytes).toBe(PART_TEXT_CAP * 2 + 4);
    expect(capped.rawUrl).toBe("/v1/cards/big?raw=1");

    const raw = mcpCardDetailView(big, { raw: true });
    expect(raw.truncated).toBe(false);
    expect(raw.content).toBe(big.content);

    const kitted = makeCard("kitted", { content: "<div class='deck'></div>", kits: ["slides"] });
    expect(mcpCardDetailView(kitted, {}).kits).toEqual(["slides"]);
    expect("kits" in mcpCardDetailView(short, {})).toBe(false);
    const hinted = makeCard("hinted", { kind: "code", content: "x", meta: { filename: "a.ts" } });
    expect(mcpCardDetailView(hinted, {}).meta).toEqual({ filename: "a.ts" });
    expect("meta" in mcpCardDetailView(short, {})).toBe(false);
  });

  it("never splits a surrogate pair at the cap", () => {
    const content = `${"a".repeat(PART_TEXT_CAP - 1)}😀rest`;
    const view = mcpCardDetailView(makeCard("emoji", { content }), {});
    expect(view.content).toBe("a".repeat(PART_TEXT_CAP - 1));
    expect(view.truncated).toBe(true);
  });

  it("cuts only before a high surrogate at the cap boundary", () => {
    const at = (tail: string) =>
      mcpCardDetailView(makeCard("s", { content: `${"a".repeat(PART_TEXT_CAP - 1)}${tail}` }), {});
    expect(at("\ud800\udc00z").content).toHaveLength(PART_TEXT_CAP - 1);
    expect(at("\udbff\udfffz").content).toHaveLength(PART_TEXT_CAP - 1);
    expect(at("\udc00zz").content).toHaveLength(PART_TEXT_CAP);
    expect(at("\ue000zz").content).toHaveLength(PART_TEXT_CAP);
    expect(at("\ud7ffzz").content).toHaveLength(PART_TEXT_CAP);
  });

  it("markSummaryView bounds text, counts ink, and folds replies into seenBy", () => {
    const mark = makeMark("m7", {
      seq: 5,
      text: "x".repeat(MAX_MARK_TEXT + 10),
      target: { cardId: cid("hero"), x: 1, y: 2, w: 3, h: 4 },
      replies: [
        { instance: iid("codex@vps-1"), status: "seen", body: null, commitSha: null, at: FIXED_NOW },
        { instance: iid("claude@mac"), status: "working", body: "on it", commitSha: null, at: FIXED_NOW },
        { instance: iid("codex@vps-1"), status: "addressed", body: "done", commitSha: "abc1234", at: FIXED_NOW },
      ],
    });
    const view = markSummaryView(mark);
    expect(view.text).toHaveLength(MAX_MARK_TEXT);
    expect(view.textTruncated).toBe(true);
    expect(view).toMatchObject({
      id: "m7",
      seq: 5,
      status: "open",
      author: "tri@mac",
      target: { cardId: "hero", x: 1, y: 2, w: 3, h: 4 },
      anchor: { x: 120, y: 20 },
      strokeCount: 1,
      shapeCount: 1,
      seenBy: { "codex@vps-1": "addressed", "claude@mac": "working" },
      replyCount: 3,
      latestReply: { instance: "codex@vps-1", status: "addressed", body: "done", at: FIXED_NOW },
      replies: [
        { instance: "claude@mac", status: "working", body: "on it", at: FIXED_NOW },
        { instance: "codex@vps-1", status: "addressed", body: "done", at: FIXED_NOW },
      ],
      cropUrl: "/v1/marks/m7/crop.png",
      createdAt: FIXED_NOW,
      resolvedAt: null,
    });

    const bare = markSummaryView(
      makeMark("m10", {
        replies: [
          { instance: iid("codex@vps-1"), status: "seen", body: null, commitSha: null, at: FIXED_NOW },
          { instance: iid("codex@vps-1"), status: "working", body: "   ", commitSha: null, at: FIXED_NOW },
        ],
      }),
    );
    expect("latestReply" in bare).toBe(false);
    expect("replies" in bare).toBe(false);
    const longReply = markSummaryView(
      makeMark("m11", {
        replies: [
          {
            instance: iid("codex@vps-1"),
            status: "addressed",
            body: "r".repeat(MAX_MARK_TEXT + 5),
            commitSha: null,
            at: FIXED_NOW,
          },
        ],
      }),
    );
    expect(longReply.latestReply?.body).toHaveLength(MAX_MARK_TEXT);
    expect(longReply.replies?.map((reply) => reply.body.length)).toEqual([MAX_MARK_TEXT]);

    expect(markSummaryView(makeMark("m9")).textTruncated).toBe(false);
    expect(markSummaryView(makeMark("m9"))).not.toHaveProperty("cardRev");
    expect("noteSize" in view).toBe(false);
    expect("lineRange" in view).toBe(false);
    expect(markSummaryView(makeMark("m7", { lineRange: { start: 3, end: 9 } })).lineRange).toEqual({
      start: 3,
      end: 9,
    });
    expect(markSummaryView(makeMark("m6", { noteSize: { w: 340, h: 180 } })).noteSize).toEqual({ w: 340, h: 180 });
    const exact = markSummaryView(makeMark("m8", { text: "y".repeat(MAX_MARK_TEXT) }));
    expect(exact.textTruncated).toBe(false);
    expect(exact.text).toHaveLength(MAX_MARK_TEXT);
  });

  describe("annotationsView", () => {
    const on = (cardId: string | null) => ({ cardId: cardId === null ? null : cid(cardId), x: 0, y: 0, w: 1, h: 1 });
    const arrow = (id: string, binding: Record<string, unknown>) =>
      ({ id, kind: "arrow", seed: 1, x1: 0, y1: 0, x2: 10, y2: 0, ...binding }) as const;
    const toCard = (targetId: string) => ({ targetKind: "card", targetId, anchor: "e" }) as const;
    const primitive = {
      id: "p1",
      kind: "rect",
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      color: "#2f3cff",
      author: iid("codex@vps-1"),
    } as const;
    const board: BoardState = {
      head: null,
      seq: 9,
      palette: "night",
      cards: [
        makeCard("hero"),
        makeCard("notes", { frame: { x: 1000, y: 0, w: 200, h: 200, zIndex: 0 } }),
        makeCard("c", { frame: { x: 2000, y: 0, w: 200, h: 200, zIndex: 0 } }),
      ],
      marks: [
        makeMark("m1", { target: on("hero") }),
        makeMark("m2", { status: "resolved", target: on("hero") }),
        makeMark("m3", { target: on("notes") }),
        makeMark("m4", { target: on(null) }),
        makeMark("m5", { target: { ...on(null), ref: { kind: "edge", id: "notes->hero" } } }),
        makeMark("m6", { target: { ...on(null), ref: { kind: "edge", id: "c->notes" } } }),
        makeMark("m7", { target: { ...on(null), ref: { kind: "shape", id: "a2" } } }),
        makeMark("m8", { target: { ...on(null), ref: { kind: "shape", id: "t1" } } }),
        makeMark("m9", { target: { ...on("hero"), ref: { kind: "card", id: "hero" } } }),
        makeMark("m10", { target: { ...on(null), ref: { kind: "primitive", id: "p1" } } }),
      ],
      edges: [
        { from: cid("notes"), to: cid("hero") },
        { from: cid("hero"), to: cid("c"), bend: { dx: 0, dy: -90 } },
        { from: cid("c"), to: cid("notes") },
      ],
      agentPrimitives: [primitive],
      canvasShapes: [
        { id: "r1", kind: "rect", seed: 1, x1: 10, y1: 10, x2: 30, y2: 50, cardId: "hero" },
        arrow("a1", { startBinding: toCard("hero") }),
        arrow("a2", { endBinding: toCard("hero") }),
        arrow("a3", { startBinding: { targetKind: "shape", targetId: "hero", anchor: "w" } }),
        arrow("a4", { endBinding: toCard("notes") }),
        { id: "t1", kind: "text", seed: 1, x: 1050, y: 100, text: "hi", size: 10, cardId: "notes" },
      ],
      canvasFrames: [
        { id: "f1", name: "Hero", x: -10, y: -10, w: 700, h: 600 },
        { id: "f2", name: "Notes", x: 990, y: -10, w: 300, h: 300 },
      ],
    };

    it("returns every open mark, edge, shape with bounds, frame with contents, and primitive", () => {
      const view = annotationsView(board, {});
      expect(view.seq).toBe(9);
      expect(view.marks.map((m) => m.id)).toEqual(["m1", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"]);
      expect(view.marks[0]).toEqual(markSummaryView(board.marks[0]!));
      expect(view.marks[3]?.target.ref).toEqual({ kind: "edge", id: "notes->hero" });
      expect(view.edges).toBe(board.edges);
      expect(view.shapes.map((s) => s.id)).toEqual(["r1", "a1", "a2", "a3", "a4", "t1"]);
      expect(view.shapes[0]).toEqual({ ...board.canvasShapes[0], bounds: { x: 10, y: 10, w: 20, h: 40 } });
      expect(view.frames).toEqual([
        { ...board.canvasFrames[0], cardIds: ["hero"], shapeIds: ["r1", "a1", "a2", "a3", "a4"] },
        { ...board.canvasFrames[1], cardIds: ["notes"], shapeIds: ["t1"] },
      ]);
      expect(view.primitives).toEqual([primitive]);
      expect(annotationsView(board, { includeResolved: true }).marks).toHaveLength(10);
      expect(annotationsView(board, { includeResolved: false }).marks).toHaveLength(9);
    });

    it("narrows to one card's marks, edges, attached or bound shapes, and enclosing frames", () => {
      const view = annotationsView(board, { cardId: cid("hero") });
      expect(view.seq).toBe(9);
      expect(view.marks.map((m) => m.id)).toEqual(["m1", "m5", "m7", "m9"]);
      expect(view.edges).toEqual(board.edges.slice(0, 2));
      expect(view.shapes.map((s) => s.id)).toEqual(["r1", "a1", "a2"]);
      expect(view.frames).toEqual([
        { ...board.canvasFrames[0], cardIds: ["hero"], shapeIds: ["r1", "a1", "a2", "a3", "a4"] },
      ]);
      expect(view.primitives).toEqual([primitive]);
      const resolved = annotationsView(board, { cardId: cid("hero"), includeResolved: true });
      expect(resolved.marks.map((m) => m.id)).toEqual(["m1", "m2", "m5", "m7", "m9"]);
      expect(annotationsView(board, { cardId: cid("notes") }).marks.map((m) => m.id)).toEqual(["m3", "m5", "m6", "m8"]);
      expect(annotationsView(board, { cardId: cid("c") }).edges).toEqual(board.edges.slice(1));
    });

    it("keeps bound shapes when no frame surrounds the card", () => {
      const unrelated = {
        ...arrow("unbound", {}),
        get x1(): number {
          throw new Error("unrelated shape bounds should be skipped");
        },
      };
      const view = annotationsView(
        { ...board, canvasFrames: [], canvasShapes: [...board.canvasShapes, unrelated] },
        { cardId: cid("hero") },
      );
      expect(view.frames).toEqual([]);
      expect(view.shapes.map((s) => s.id)).toEqual(["r1", "a1", "a2"]);
      expect(view.shapes[0]?.bounds).toEqual({ x: 10, y: 10, w: 20, h: 40 });
      expect(annotationsView(board, { cardId: cid("missing") }).frames).toEqual([]);
    });

    it("matches a naive O(M * (E + S)) reference across every card and resolved filter", () => {
      const naiveMarksForCard = (targetCardId: ReturnType<typeof cid>, includeResolved: boolean) => {
        const edges = board.edges.filter((e) => e.from === targetCardId || e.to === targetCardId);
        const shapes = board.canvasShapes.filter(
          (s) =>
            s.cardId === targetCardId ||
            ("x1" in s &&
              [s.startBinding, s.endBinding].some((b) => b?.targetKind === "card" && b.targetId === targetCardId)),
        );
        const keys = [
          `card:${targetCardId}`,
          ...edges.map((e) => `edge:${e.from}->${e.to}`),
          ...shapes.map((s) => `shape:${s.id}`),
        ];
        return board.marks
          .filter((m) => includeResolved || m.status === "open")
          .filter((m) => {
            const ref =
              m.target.ref ?? (m.target.cardId === null ? null : { kind: "card" as const, id: m.target.cardId });
            return ref !== null && keys.includes(`${ref.kind}:${ref.id}`);
          })
          .map((m) => m.id);
      };
      for (const id of [cid("hero"), cid("notes"), cid("c")]) {
        for (const includeResolved of [false, true]) {
          const first = annotationsView(board, { cardId: id, includeResolved });
          expect(first.marks.map((m) => m.id)).toEqual(naiveMarksForCard(id, includeResolved));
          expect(annotationsView(board, { cardId: id, includeResolved })).toBe(first);
        }
      }
      expect(annotationsView({ ...board }, { cardId: cid("hero") })).not.toBe(
        annotationsView(board, { cardId: cid("hero") }),
      );
      const freshBoard: BoardState = { ...board };
      const allOpen = annotationsView(freshBoard, {});
      const allResolved = annotationsView(freshBoard, { includeResolved: true });
      expect(annotationsView(freshBoard, {})).toBe(allOpen);
      expect(annotationsView(freshBoard, { includeResolved: true })).toBe(allResolved);
      expect(allResolved).not.toBe(allOpen);
      const cachedKeys = Array.from({ length: 31 }, (_, i) =>
        annotationsView(freshBoard, { cardId: cid(`card-${i}`) }),
      );
      expect(annotationsView(freshBoard, { cardId: cid("card-30") })).toBe(cachedKeys[30]);
      const overflowA = annotationsView(freshBoard, { cardId: cid("card-overflow") });
      const overflowB = annotationsView(freshBoard, { cardId: cid("card-overflow") });
      expect(overflowB).not.toBe(overflowA);
    });
  });

  it("includes submittedAt on markSummaryView only when present", () => {
    expect("submittedAt" in markSummaryView(makeMark("m1"))).toBe(false);
    expect(markSummaryView(makeMark("m1", { submittedAt: "2026-01-15T12:00:00.000Z" })).submittedAt).toBe(
      "2026-01-15T12:00:00.000Z",
    );
  });
});
