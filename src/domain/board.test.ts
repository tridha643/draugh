import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { ACK_STATUSES, MARK_STATUSES, MarkRecord, MarkTarget, MarkTargetKind, MarkTargetRef } from "./mark-record.ts";
import { AgentPrimitive, agentColorOf } from "./canvas-shapes.ts";
import {
  BaseVersion,
  CardId,
  InstanceId,
  MarkId,
  baseVersionOf,
  parseCardId,
  parseInstanceId,
  parseMarkId,
} from "./board-ids.ts";
import { BoardState, CardRecord, SCOPES } from "./board.ts";
import { TweetId, isAllowedXUrl, parseTweetRef } from "./tweet-ref.ts";
import {
  CardMeta,
  DIFF_LAYOUTS,
  HTML_KITS,
  cardExtensionForKind,
  forkCardId,
  resolveCardKits,
  resolveCardMeta,
} from "./card-meta.ts";
import { EDGE_STYLES, Edge, replaceIncomingEdges, toggledEdges, validateTreeEdgeAdditions } from "./card-edges.ts";
import { AGENT_COLOR, CARD_KINDS, LINE_ROUTINGS, MARK_TARGET_KINDS, MARK_TONES, PALETTES } from "./board-values.ts";

describe("domain/board", () => {
  it("locks the v1 vocabularies", () => {
    expect(CARD_KINDS).toEqual([
      "html",
      "md",
      "diff",
      "shader",
      "x-post",
      "image",
      "code",
      "terminal",
      "json",
      "trace",
    ]);
    expect(DIFF_LAYOUTS).toEqual(["unified", "split"]);
    expect(HTML_KITS).toEqual(["issues", "slides"]);
    expect(PALETTES).toEqual(["light", "peach", "black", "night"]);
    expect(SCOPES).toEqual(["read", "write", "edit", "ingest", "webhooks"]);
    expect(MARK_STATUSES).toEqual(["open", "resolved"]);
    expect(ACK_STATUSES).toEqual(["seen", "working", "addressed"]);
    expect(MARK_TONES).toEqual(["default", "butter", "rose", "mist", "sage"]);
  });

  it("pins mark targets to one of five canvas object kinds by a 1-140 char id", () => {
    expect(MARK_TARGET_KINDS).toEqual(["card", "shape", "frame", "edge", "primitive"]);
    const decodeKind = Schema.decodeUnknownOption(MarkTargetKind);
    expect(MARK_TARGET_KINDS.every((kind) => decodeKind(kind)._tag === "Some")).toBe(true);
    expect(decodeKind("note")._tag).toBe("None");
    const decodeRef = Schema.decodeUnknownOption(MarkTargetRef);
    expect(decodeRef({ kind: "edge", id: "a->b" })._tag).toBe("Some");
    expect(decodeRef({ kind: "shape", id: "x" })._tag).toBe("Some");
    expect(decodeRef({ kind: "shape", id: "x".repeat(140) })._tag).toBe("Some");
    expect(decodeRef({ kind: "shape", id: "x".repeat(141) })._tag).toBe("None");
    expect(decodeRef({ kind: "shape", id: "" })._tag).toBe("None");
    const box = { cardId: null, x: 0, y: 0, w: 10, h: 10 };
    const decodeTarget = Schema.decodeUnknownSync(MarkTarget);
    expect(decodeTarget({ ...box, ref: { kind: "frame", id: "f1" } })).toEqual({
      ...box,
      ref: { kind: "frame", id: "f1" },
    });
    expect(decodeTarget(box)).toEqual(box);
  });

  it("parses card ids as safe lowercase file stems", () => {
    expect(parseCardId(" welcome ")).toBe("welcome");
    expect(parseCardId("a1_b-2")).toBe("a1_b-2");
    expect(parseCardId("x".repeat(64))).toBe("x".repeat(64));
    expect(parseCardId("x".repeat(65))).toBeNull();
    expect(parseCardId("Welcome")).toBeNull();
    expect(parseCardId("-lead")).toBeNull();
    expect(parseCardId("../etc")).toBeNull();
    expect(parseCardId("")).toBeNull();
  });

  it("parses mark ids with or without the # handle", () => {
    expect(parseMarkId("m1")).toBe("m1");
    expect(parseMarkId(" #m42 ")).toBe("m42");
    expect(parseMarkId("m0")).toBeNull();
    expect(parseMarkId("m")).toBeNull();
    expect(parseMarkId("x1")).toBeNull();
    expect(parseMarkId("m1a")).toBeNull();
    expect(parseMarkId("am1")).toBeNull();
    expect(parseMarkId("m#1")).toBeNull();
  });

  it("parses name@label instances case-insensitively", () => {
    expect(parseInstanceId("Codex@VPS-1")).toBe("codex@vps-1");
    expect(parseInstanceId(" tri@mac ")).toBe("tri@mac");
    expect(parseInstanceId("claude@mac.local")).toBe("claude@mac.local");
    expect(parseInstanceId("tri")).toBeNull();
    expect(parseInstanceId("@mac")).toBeNull();
    expect(parseInstanceId("tri@")).toBeNull();
    expect(parseInstanceId("tri@mac@x")).toBeNull();
    expect(parseInstanceId("tri bot@mac")).toBeNull();
  });

  it("parses allowlisted https X/Twitter status URLs and bare snowflakes, rejecting arbitrary hosts and schemes", () => {
    expect(parseTweetRef("https://x.com/alice/status/123?s=20")).toEqual({
      id: "123",
      url: "https://x.com/alice/status/123",
      authorHandle: "alice",
    });
    expect(parseTweetRef("https://twitter.com/Bob/status/456")).toEqual({
      id: "456",
      url: "https://x.com/Bob/status/456",
      authorHandle: "Bob",
    });
    for (const host of [
      "mobile.twitter.com",
      "mobile.x.com",
      "fxtwitter.com",
      "api.fxtwitter.com",
      "publish.twitter.com",
    ]) {
      expect(isAllowedXUrl(`https://${host}/alice/status/123`), host).toBe(true);
      expect(parseTweetRef(`https://${host}/alice/status/123/photo/1`), host).toEqual({
        id: "123",
        url: "https://x.com/alice/status/123",
        authorHandle: "alice",
      });
    }
    expect(parseTweetRef(" 789 ")).toEqual({ id: "789", url: "https://x.com/i/status/789", authorHandle: null });
    for (const bad of [
      `https://x.com/a/status/${"1".repeat(26)}`,
      "https://example.com/post/1",
      "https://evil.com/x.com/alice/status/123",
      "https://evil-x.com/alice/status/123",
      "https://x.com.evil.com/alice/status/123",
      "http://x.com/alice/status/123",
      "http://twitter.com/alice/status/123",
      "file:///x.com/alice/status/123",
      "javascript:x.com/alice/status/123",
      "https://user@x.com/alice/status/123",
      "https://user:pass@x.com/alice/status/123",
      "https://x.com:8443/alice/status/123",
      "twitter.com/alice/status/123",
      "https://x.com/alice/likes/123",
      "https://x.com/prefix/alice/status/123",
      "https://x.com/alice/status/123abc",
      "https://x.com/bad-handle!/status/123",
      "12a",
      "",
    ]) {
      expect(parseTweetRef(bad), bad).toBeNull();
    }
    expect(isAllowedXUrl("http://x.com/a/status/1")).toBe(false);
    expect(isAllowedXUrl("https://127.0.0.1:4242/auth/approve")).toBe(false);
    expect(isAllowedXUrl("https://user@x.com/a")).toBe(false);
    expect(isAllowedXUrl("https://:pass@x.com/a")).toBe(false);
    expect(isAllowedXUrl("https://x.com:8443/a")).toBe(false);
  });

  it("brands every identifier schema", () => {
    const brandsOf = (schema: Schema.Top) =>
      (schema.ast.checks?.at(-1)?.annotations as { readonly brands?: ReadonlyArray<string> } | undefined)?.brands;
    expect([CardId, MarkId, InstanceId, TweetId, BaseVersion].map(brandsOf)).toEqual([
      ["CardId"],
      ["MarkId"],
      ["InstanceId"],
      ["TweetId"],
      ["BaseVersion"],
    ]);
  });

  it("hashes content into a sha256 baseVersion", () => {
    expect(baseVersionOf("")).toBe("sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(baseVersionOf("a")).not.toBe(baseVersionOf("b"));
  });

  it("keeps agents in cobalt and away from the human's crimson", () => {
    expect(agentColorOf(undefined)).toBe(AGENT_COLOR);
    expect(agentColorOf("#F43F5E")).toBe(AGENT_COLOR);
    expect(agentColorOf("#d62839")).toBe(AGENT_COLOR);
    expect(agentColorOf("#00AA88")).toBe("#00aa88");
    const rect = { id: "p1", kind: "rect", x: 0, y: 0, w: 1, h: 1, color: "#2f3cff", author: "codex@vps-1" };
    expect(Schema.decodeUnknownSync(AgentPrimitive)(rect)).toEqual(rect);
    expect(() => Schema.decodeUnknownSync(AgentPrimitive)({ ...rect, color: "red" })).toThrow();
    expect(() => Schema.decodeUnknownSync(AgentPrimitive)({ ...rect, id: "-bad" })).toThrow();
    expect(() => Schema.decodeUnknownSync(AgentPrimitive)({ ...rect, text: "x".repeat(501) })).toThrow();
  });

  it("derives a stable, bounded fork id per author and idempotency key", () => {
    const source = Schema.decodeSync(CardId)("hero");
    const author = Schema.decodeSync(InstanceId)("codex@vps-1");
    const id = forkCardId(source, author, "k1");
    expect(id).toMatch(/^hero-[0-9a-f]{6}$/);
    expect(forkCardId(source, author, "k1")).toBe(id);
    expect(forkCardId(source, author, "k2")).not.toBe(id);
    expect(forkCardId(source, Schema.decodeSync(InstanceId)("tri@mac"), "k1")).not.toBe(id);
    const long = forkCardId(Schema.decodeSync(CardId)("a".repeat(64)), author, "k1");
    expect(long).toHaveLength(64);
    expect(long.startsWith(`${"a".repeat(57)}-`)).toBe(true);
  });

  it("caps picked-element metadata on mark targets", () => {
    const element = { selector: "main > button", tag: "button", textSnippet: "Ship", outerHtmlSnippet: "<button>" };
    const target = { cardId: "hero", x: 0, y: 0, w: 1, h: 1, element };
    expect(Schema.decodeUnknownSync(MarkTarget)(target)).toEqual(target);
    for (const [key, max] of [
      ["selector", 240],
      ["tag", 40],
      ["textSnippet", 240],
      ["outerHtmlSnippet", 600],
    ] as const) {
      const ok = { ...target, element: { ...element, [key]: "x".repeat(max) } };
      expect(Schema.decodeUnknownSync(MarkTarget)(ok)).toEqual(ok);
      expect(() =>
        Schema.decodeUnknownSync(MarkTarget)({ ...target, element: { ...element, [key]: "x".repeat(max + 1) } }),
      ).toThrow();
    }
  });

  it("bounds the Card revision and props in picked views", () => {
    const decode = (props: unknown, rev = 1) =>
      Schema.decodeUnknownSync(MarkTarget)({
        cardId: "hero",
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        element: { selector: "#pg", tag: "g", textSnippet: "", outerHtmlSnippet: "", view: { rev, props } },
      }).element?.view;
    const many = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`p${i}`, i]));
    expect(decode(many)).toEqual({ rev: 1, props: many });
    const props = { ["k".repeat(40)]: "s".repeat(80), labels: false };
    expect(decode({ ...props, ["k".repeat(41)]: "long" })).toEqual({ rev: 1, props });
    expect(() => decode(props, 0)).toThrow();
    for (const invalid of [{ ...many, extra: 1 }, { name: "s".repeat(81) }, { gap: null }, { gap: { value: 3 } }]) {
      expect(() => decode(invalid)).toThrow();
    }
  });

  it("carries a picked element's computed styles and rect, capped", () => {
    const element = { selector: "p", tag: "p", textSnippet: "", outerHtmlSnippet: "<p>" };
    const target = { cardId: null, x: 0, y: 0, w: 1, h: 1 };
    const styled = {
      ...target,
      element: { ...element, styles: { ["k".repeat(40)]: "v".repeat(160) }, rect: { x: 1, y: 2, w: 3, h: 4 } },
    };
    expect(Schema.decodeUnknownSync(MarkTarget)(styled)).toEqual(styled);
    const many = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`p${i}`, "1px"]));
    const full = { ...target, element: { ...element, styles: many } };
    expect(Schema.decodeUnknownSync(MarkTarget)(full)).toEqual(full);
    const longKey = { ...target, element: { ...element, styles: { ["k".repeat(41)]: "v", ok: "1" } } };
    expect(Schema.decodeUnknownSync(MarkTarget)(longKey)).toEqual({
      ...target,
      element: { ...element, styles: { ok: "1" } },
    });
    for (const styles of [{ ...many, p24: "1px" }, { k: "v".repeat(161) }]) {
      expect(() => Schema.decodeUnknownSync(MarkTarget)({ ...target, element: { ...element, styles } })).toThrow();
    }
  });

  it("maps every card kind to its file extension", () => {
    expect(CARD_KINDS.map(cardExtensionForKind)).toEqual([
      "html",
      "md",
      "diff",
      "glsl",
      "x.json",
      "image.json",
      "code.txt",
      "term.txt",
      "json",
      "trace.json",
    ]);
  });

  it("decodes persisted board records and rejects malformed ones", () => {
    const card = {
      id: "welcome",
      kind: "md",
      title: "Welcome",
      content: "# hi",
      frame: { x: 0, y: 0, w: 320, h: 200, zIndex: 1 },
      baseVersion: baseVersionOf("# hi"),
      rev: 1,
      seq: 3,
      author: "codex@vps-1",
      updatedAt: "2026-01-15T10:00:00.000Z",
    };
    const mark = {
      id: "m1",
      seq: 4,
      author: "tri@mac",
      status: "open",
      text: "fix",
      target: { cardId: "welcome", x: 0, y: 0, w: 10, h: 10 },
      anchor: { x: 1, y: 2 },
      strokes: [{ id: "s", points: [{ x: 0, y: 0, pressure: 1 }], size: 3 }],
      shapes: [{ id: "r", shape: "rect", x: 0, y: 0, w: -4, h: 4, seed: 9, hachure: true }],
      replies: [{ instance: "codex@vps-1", status: "seen", body: null, commitSha: null, at: "t" }],
      createdAt: "t",
      resolvedAt: null,
    };
    const board = {
      head: null,
      seq: 4,
      palette: "night",
      cards: [card],
      marks: [mark],
      edges: [],
      agentPrimitives: [],
      canvasShapes: [
        { id: "s1", kind: "stroke", seed: 1, points: [[0, 0, 0.5]], size: 4, cardId: "a", color: "#d62839" },
        {
          id: "r1",
          kind: "arrow",
          seed: 2,
          x1: 0,
          y1: 0,
          x2: 10,
          y2: 10,
          curve: { x: 5, y: 1 },
          routing: "elbow",
          strokeStyle: "smooth",
          fillStyle: "solid",
          fill: true,
          rotation: 0.5,
          strokeWidth: 2,
          opacity: 0.8,
          markId: "m1",
          startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
          endBinding: { targetKind: "shape", targetId: "rect", anchor: "nw" },
        },
        ...(["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const).map((anchor, i) => ({
          id: `bound-${anchor}`,
          kind: "line" as const,
          seed: 5,
          x1: 0,
          y1: 0,
          x2: 1,
          y2: 1,
          startBinding: { targetKind: (["card", "shape", "frame"] as const)[i % 3]!, targetId: "f1", anchor },
        })),
        { id: "t1", kind: "text", seed: 3, x: 1, y: 2, text: "Persist me", size: 20 },
        ...(["rect", "diamond", "ellipse", "line"] as const).map((kind) => ({
          id: kind,
          kind,
          seed: 4,
          x1: 0,
          y1: 0,
          x2: 1,
          y2: 1,
        })),
      ],
      canvasFrames: [{ id: "f1", name: "Sprint 1", x: 0, y: 0, w: 100, h: 50 }],
    };
    expect(Schema.decodeUnknownSync(BoardState)(board)).toEqual(board);
    expect(() =>
      Schema.decodeUnknownSync(BoardState)({ ...board, canvasShapes: [{ id: "x", kind: "blob", seed: 1 }] }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(BoardState)({
        ...board,
        canvasShapes: [{ id: "x", kind: "stroke", seed: 1, points: [[0, 0]], size: 1 }],
      }),
    ).toThrow();
    const line = { id: "l", kind: "line", seed: 1, x1: 0, y1: 0, x2: 1, y2: 1 };
    for (const binding of [
      { targetKind: "card", targetId: "a", anchor: "north" },
      { targetKind: "edge", targetId: "a", anchor: "n" },
      { targetKind: "card", targetId: "", anchor: "n" },
      { targetKind: "card", anchor: "n" },
    ]) {
      for (const key of ["startBinding", "endBinding"]) {
        expect(() =>
          Schema.decodeUnknownSync(BoardState)({ ...board, canvasShapes: [{ ...line, [key]: binding }] }),
        ).toThrow();
      }
    }
    expect(() => Schema.decodeUnknownSync(CardRecord)({ ...card, rev: 0 })).toThrow();
    for (const bad of ["sha256:abc", `x${card.baseVersion}`, `${card.baseVersion}0`]) {
      expect(() => Schema.decodeUnknownSync(CardRecord)({ ...card, baseVersion: bad })).toThrow();
    }
    for (const shape of ["rect", "ellipse", "line", "arrow"]) {
      const shapes = [{ id: "r", shape, x: 0, y: 0, w: 1, h: 1, seed: 1, hachure: false }];
      expect(Schema.decodeUnknownSync(MarkRecord)({ ...mark, shapes }).shapes[0]?.shape).toBe(shape);
    }
    expect(() => Schema.decodeUnknownSync(CardRecord)({ ...card, frame: { ...card.frame, w: 0 } })).toThrow();
    expect(() => Schema.decodeUnknownSync(CardRecord)({ ...card, seq: -1 })).toThrow();
    const badPressure = [{ id: "s", points: [{ x: 0, y: 0, pressure: 1.5 }], size: 3 }];
    expect(() => Schema.decodeUnknownSync(MarkRecord)({ ...mark, strokes: badPressure })).toThrow();
  });

  it("resolves HTML kits cleanly across creates, updates, clears, and non-HTML kinds", () => {
    expect(resolveCardKits("html", undefined, undefined)).toBeUndefined();
    expect(resolveCardKits("html", [], undefined)).toBeUndefined();
    expect(resolveCardKits("html", ["issues", "issues", "slides"], undefined)).toEqual(["issues", "slides"]);
    expect(resolveCardKits("html", undefined, ["issues"])).toEqual(["issues"]);
    expect(resolveCardKits("html", [], ["issues"])).toBeUndefined();
    expect(resolveCardKits("md", ["issues"], ["slides"])).toBeUndefined();
  });

  it("bounds card render hints", () => {
    const ok = (meta: unknown) => Schema.decodeUnknownOption(CardMeta)(meta)._tag === "Some";
    expect(ok({})).toBe(true);
    expect(ok({ language: "ts" })).toBe(true);
    expect(ok({ language: "TS" })).toBe(true);
    expect(ok({ language: "c++" })).toBe(true);
    expect(ok({ language: "objective-c.x_y#" })).toBe(true);
    expect(ok({ language: "a".repeat(40) })).toBe(true);
    expect(ok({ language: "a".repeat(41) })).toBe(false);
    expect(ok({ language: "" })).toBe(false);
    expect(ok({ language: "-ts" })).toBe(false);
    expect(ok({ language: "t s" })).toBe(false);
    expect(ok({ language: "ts\n" })).toBe(false);
    expect(ok({ language: "\nts" })).toBe(false);
    expect(ok({ filename: "a" })).toBe(true);
    expect(ok({ filename: "a".repeat(240) })).toBe(true);
    expect(ok({ filename: "a".repeat(241) })).toBe(false);
    expect(ok({ filename: "" })).toBe(false);
    expect(ok({ lineStart: 1 })).toBe(true);
    expect(ok({ lineStart: 10_000_000 })).toBe(true);
    expect(ok({ lineStart: 10_000_001 })).toBe(false);
    expect(ok({ lineStart: 0 })).toBe(false);
    expect(ok({ lineStart: 1.5 })).toBe(false);
    expect(ok({ cols: 20 })).toBe(true);
    expect(ok({ cols: 400 })).toBe(true);
    expect(ok({ cols: 19 })).toBe(false);
    expect(ok({ cols: 401 })).toBe(false);
    expect(ok({ cols: 80.5 })).toBe(false);
    expect(ok({ diffLayout: "split" })).toBe(true);
    expect(ok({ diffLayout: "unified" })).toBe(true);
    expect(ok({ diffLayout: "stacked" })).toBe(false);
    const card = {
      id: "c",
      kind: "code",
      title: "c",
      content: "x",
      frame: { x: 0, y: 0, w: 1, h: 1, zIndex: 0 },
      baseVersion: baseVersionOf("x"),
      rev: 1,
      seq: 1,
      author: "codex@vps-1",
      updatedAt: "2026-01-01T00:00:00.000Z",
      meta: { language: "ts", lineStart: 3 },
    };
    expect(Schema.decodeUnknownSync(CardRecord)(card).meta).toEqual({ language: "ts", lineStart: 3 });
  });

  it("keeps only the render hints a kind uses, preserved when omitted and cleared when empty", () => {
    const all = { language: "ts", filename: "a.ts", lineStart: 4, cols: 80, diffLayout: "split" } as const;
    expect(resolveCardMeta("code", all, undefined)).toEqual({ language: "ts", filename: "a.ts", lineStart: 4 });
    expect(resolveCardMeta("terminal", all, undefined)).toEqual({ cols: 80 });
    expect(resolveCardMeta("diff", all, undefined)).toEqual({ diffLayout: "split" });
    expect(resolveCardMeta("html", all, all)).toBeUndefined();
    expect(resolveCardMeta("json", all, all)).toBeUndefined();
    expect(resolveCardMeta("code", undefined, { lineStart: 9 })).toEqual({ lineStart: 9 });
    expect(resolveCardMeta("code", { filename: "b.ts" }, { lineStart: 9 })).toEqual({ filename: "b.ts" });
    expect(resolveCardMeta("code", {}, { lineStart: 9 })).toBeUndefined();
    expect(resolveCardMeta("code", undefined, undefined)).toBeUndefined();
    expect(resolveCardMeta("terminal", undefined, { language: "ts" })).toBeUndefined();
  });

  it("decodes styled edges and keeps bare edges backwards-compatible", () => {
    expect(EDGE_STYLES).toEqual(["smooth", "sketchy", "dashed", "dotted", "flow", "none"]);
    expect(LINE_ROUTINGS).toEqual(["straight", "curved", "elbow"]);
    const decode = Schema.decodeUnknownSync(Edge);
    expect(decode({ from: "a", to: "b" })).toEqual({ from: "a", to: "b" });
    const styled = {
      from: "a",
      to: "b",
      style: "sketchy",
      routing: "elbow",
      color: "#2F3CFF",
      bend: { dx: 4, dy: -8 },
    };
    expect(decode(styled)).toEqual(styled);
    expect(decode({ ...styled, style: "dashed" }).style).toBe("dashed");
    expect(decode({ ...styled, style: "flow" }).style).toBe("flow");
    expect(() => decode({ from: "a", to: "b", style: "wobbly" })).toThrow();
    expect(() => decode({ from: "a", to: "b", routing: "zigzag" })).toThrow();
    expect(() => decode({ from: "a", to: "b", color: "red" })).toThrow();
    expect(() => decode({ from: "a", to: "b", bend: { dx: Number.NaN, dy: 0 } })).toThrow();
  });

  describe("replaceIncomingEdges", () => {
    const ab = { from: CardId.make("a"), to: CardId.make("b") } as Edge;
    const ac = { from: CardId.make("a"), to: CardId.make("c") } as Edge;
    const xc = { from: CardId.make("x"), to: CardId.make("c") } as Edge;

    it("keeps the list when nothing is sent and swaps the card's inbound edges otherwise", () => {
      const edges = [ab, ac];
      expect(replaceIncomingEdges(edges, CardId.make("c"), undefined)).toBe(edges);
      expect(replaceIncomingEdges(edges, CardId.make("c"), [xc])).toEqual([ab, xc]);
      expect(replaceIncomingEdges(edges, CardId.make("c"), [])).toEqual([ab]);
    });

    it("replaces an already-listed edge in place instead of duplicating it", () => {
      const sketchy: Edge = { ...ab, style: "sketchy" };
      expect(replaceIncomingEdges([ab, ac], CardId.make("c"), [sketchy])).toEqual([sketchy]);
      expect(replaceIncomingEdges([ab, xc], CardId.make("c"), [sketchy, ac])).toEqual([sketchy, ac]);
      expect(replaceIncomingEdges([], CardId.make("c"), [ac, ac])).toEqual([ac]);
    });
  });

  describe("toggledEdges", () => {
    const ab = { from: CardId.make("a"), to: CardId.make("b") } as Edge;
    const ac = { from: CardId.make("a"), to: CardId.make("c") } as Edge;
    const cb = { from: CardId.make("c"), to: CardId.make("b") } as Edge;

    it("adds a new edge and removes an existing one", () => {
      expect(toggledEdges([ac], ab, true)).toEqual([ac, ab]);
      expect(toggledEdges([ac, ab, cb], ab, false)).toEqual([ac, cb]);
    });

    it("returns null for a repeat connect or a missing disconnect", () => {
      expect(toggledEdges([ab], ab, true)).toBeNull();
      expect(toggledEdges([ab], ac, false)).toBeNull();
      expect(toggledEdges([ab], cb, false)).toBeNull();
    });

    it("restyles an existing edge in place, merging only the look fields it sets", () => {
      const bent: Edge = { ...ab, routing: "curved", bend: { dx: 10, dy: 20 } };
      const restyled = toggledEdges([ac, bent, cb], { ...ab, style: "sketchy", color: "#ff0000" }, true);
      expect(restyled).toEqual([ac, { ...bent, style: "sketchy", color: "#ff0000" }, cb]);
      expect(toggledEdges([bent], { ...ab, routing: "curved" }, true)).toBeNull();
      expect(toggledEdges([bent], ab, true)).toBeNull();
      expect(toggledEdges([bent], { ...ab, routing: "elbow" }, true)).toEqual([{ ...bent, routing: "elbow" }]);
      expect(toggledEdges([bent], { ...ab, bend: { dx: 10, dy: 21 } }, true)).toEqual([
        { ...bent, bend: { dx: 10, dy: 21 } },
      ]);
    });

    it("clears a bend with bend: null and never stores the null", () => {
      const bent: Edge = { ...ab, routing: "curved", bend: { dx: 10, dy: 20 } };
      expect(toggledEdges([bent], { ...ab, bend: null }, true)).toEqual([{ ...ab, routing: "curved" }]);
      expect(toggledEdges([{ ...ab, routing: "curved" }], { ...ab, bend: null }, true)).toBeNull();
      expect(toggledEdges([], { ...ab, bend: null }, true)).toEqual([ab]);
      expect(toggledEdges([], { ...ab, bend: { dx: 0, dy: -90 } }, true)).toEqual([
        { ...ab, bend: { dx: 0, dy: -90 } },
      ]);
    });
  });

  describe("validateTreeEdgeAdditions", () => {
    const a = CardId.make("a");
    const b = CardId.make("b");
    const c = CardId.make("c");
    const d = CardId.make("d");

    it("allows valid forest branches, multi-root trees, and restyling an existing edge", () => {
      expect(
        validateTreeEdgeAdditions(
          [],
          [
            { from: a, to: b },
            { from: a, to: c },
          ],
        ),
      ).toBeNull();
      expect(validateTreeEdgeAdditions([{ from: a, to: b }], [{ from: a, to: b }])).toBeNull();
      expect(validateTreeEdgeAdditions([{ from: a, to: b }], [{ from: c, to: d }])).toBeNull();
    });

    it("rejects self-loops, second parents, and direct or indirect cycles (even across legacy cycles)", () => {
      expect(validateTreeEdgeAdditions([], [{ from: a, to: a }])).toEqual({
        message: "a card cannot connect to itself",
        issue: { path: "to", message: "must differ from from" },
      });
      expect(validateTreeEdgeAdditions([{ from: a, to: b }], [{ from: c, to: b }])).toEqual({
        message: "lineage edges must form a tree: card b already has parent a",
        issue: { path: "to", message: "card b already has parent a; disconnect a -> b first" },
      });
      expect(
        validateTreeEdgeAdditions(
          [],
          [
            { from: a, to: c },
            { from: b, to: c },
          ],
        ),
      ).toEqual({
        message: "lineage edges must form a tree: card c already has parent a",
        issue: { path: "to", message: "card c already has parent a; disconnect a -> c first" },
      });
      expect(validateTreeEdgeAdditions([{ from: a, to: b }], [{ from: b, to: a }])).toEqual({
        message: "lineage edges must form a tree: adding b -> a creates a cycle",
        issue: { path: "to", message: "backlink or cycle detected: a is already an ancestor of b" },
      });
      expect(
        validateTreeEdgeAdditions(
          [
            { from: a, to: b },
            { from: b, to: c },
          ],
          [{ from: c, to: a }],
        ),
      ).toEqual({
        message: "lineage edges must form a tree: adding c -> a creates a cycle",
        issue: { path: "to", message: "backlink or cycle detected: a is already an ancestor of c" },
      });
      expect(
        validateTreeEdgeAdditions(
          [
            { from: a, to: b },
            { from: b, to: a },
          ],
          [{ from: a, to: c }],
        ),
      ).toBeNull();
      expect(
        validateTreeEdgeAdditions(
          [
            { from: a, to: b },
            { from: c, to: b },
          ],
          [{ from: b, to: c }],
        ),
      ).toEqual({
        message: "lineage edges must form a tree: adding b -> c creates a cycle",
        issue: { path: "to", message: "backlink or cycle detected: c is already an ancestor of b" },
      });
    });
  });
});
