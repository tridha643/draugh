import { describe, expect, it } from "vitest";
import {
  BOARD_FIELDS,
  CARD_DETAIL_FIELDS,
  FEED_ITEM_FIELDS,
  MARK_SUMMARY_FIELDS,
  TRACE_STEP_FIELDS,
  WORKSPACE_FIELDS,
  decodeFeedCursor,
  decodeIndexCursor,
  decodeMarkCursor,
  encodeFeedCursor,
  encodeIndexCursor,
  encodeMarkCursor,
  parseFieldMask,
  pickEntries,
  splitCsv,
} from "./projection.ts";
import type { BoardState, CardRecord } from "./board.ts";
import { traceView, type TraceStep } from "./trace.ts";
import { recentFeed, type FeedSource } from "./workspace.ts";
import { bid, cid, iid, makeCard, mid, pid } from "../../test/fakes.ts";

const boardStateWith = (cards: ReadonlyArray<CardRecord>): BoardState => ({
  head: null,
  seq: cards.length,
  palette: "night",
  cards,
  edges: [],
  marks: [],
  agentPrimitives: [],
  canvasShapes: [],
  canvasFrames: [],
});

describe("domain/projection", () => {
  it("splits comma-separated values and validates field masks", () => {
    expect(splitCsv(" a , , b,a ")).toEqual(["a", "b", "a"]);
    expect(parseFieldMask("id, title, id", CARD_DETAIL_FIELDS)).toEqual({ ok: true, fields: ["id", "title"] });
    expect(parseFieldMask(" , ", CARD_DETAIL_FIELDS)).toEqual({
      ok: false,
      message: "fields must list at least one field name",
    });
    expect(parseFieldMask("id,nope,bad", CARD_DETAIL_FIELDS)).toEqual({
      ok: false,
      message: "unknown field(s): nope, bad",
    });
    expect(BOARD_FIELDS.has("cards")).toBe(true);
    expect(BOARD_FIELDS.has("marks")).toBe(true);
    expect(BOARD_FIELDS.has("readonly")).toBe(true);
    expect(WORKSPACE_FIELDS.has("boards")).toBe(true);
    expect(FEED_ITEM_FIELDS.has("cardId")).toBe(true);
    expect(MARK_SUMMARY_FIELDS.has("status")).toBe(true);
    expect(TRACE_STEP_FIELDS.has("title")).toBe(true);
  });

  it("projects entries in requested order and drops undefined fields", () => {
    const out = pickEntries(
      [
        ["b", 2],
        ["a", 1],
        ["c", undefined],
      ],
      ["a", "c", "b", "missing"],
    );
    expect(Object.keys(out)).toEqual(["a", "b"]);
    expect(out).toEqual({ a: 1, b: 2 });
  });

  it("round-trips feed and index cursors and rejects malformed tokens", () => {
    const feedToken = encodeFeedCursor({
      updatedAt: "2026-01-01T00:00:00.000Z",
      boardId: bid("main"),
      cardId: cid("c1"),
    });
    expect(decodeFeedCursor(feedToken)).toEqual({
      updatedAt: "2026-01-01T00:00:00.000Z",
      boardId: "main",
      cardId: "c1",
    });
    expect(decodeFeedCursor("")).toBeNull();
    expect(decodeFeedCursor("!abc")).toBeNull();
    expect(decodeFeedCursor("abc!")).toBeNull();
    expect(decodeFeedCursor("not!base64")).toBeNull();
    expect(decodeFeedCursor(Buffer.from("only-two\0parts").toString("base64url"))).toBeNull();
    expect(decodeFeedCursor(Buffer.from("2026\0\0c1").toString("base64url"))).toBeNull();

    expect(decodeIndexCursor(encodeIndexCursor(0))).toBe(0);
    expect(decodeIndexCursor(encodeIndexCursor(42))).toBe(42);
    expect(decodeIndexCursor(`!${encodeIndexCursor(5)}`)).toBeNull();
    expect(decodeIndexCursor(`${encodeIndexCursor(5)}!`)).toBeNull();
    expect(decodeIndexCursor("")).toBeNull();
    expect(decodeIndexCursor("bad!token")).toBeNull();
    expect(decodeIndexCursor(Buffer.from("-1").toString("base64url"))).toBeNull();
    expect(decodeIndexCursor(Buffer.from("12.3").toString("base64url"))).toBeNull();
    expect(decodeIndexCursor(Buffer.from("01").toString("base64url"))).toBeNull();
    expect(decodeIndexCursor(Buffer.from("9007199254740993").toString("base64url"))).toBeNull();
  });

  it("reads mark positions and legacy sequence cursors, rejecting malformed keys", () => {
    const position = { seq: 42, id: mid("m10") };
    expect(decodeMarkCursor(encodeMarkCursor(position))).toEqual(position);
    expect(decodeMarkCursor(encodeIndexCursor(42))).toEqual({ seq: 42, id: null });
    for (const raw of ["-1\0m1", "42\0", "42\0m0", "42\0m1\0extra", "42\0m1\0"]) {
      expect(decodeMarkCursor(Buffer.from(raw).toString("base64url"))).toBeNull();
    }
  });

  it("paginates recentFeed deterministically with opt-in cursor while leaving default shape unchanged", () => {
    const tSame = "2026-01-02T00:00:00.000Z";
    const tOlder = "2026-01-01T00:00:00.000Z";
    const mkBoard = (id: string) => ({
      id: bid(id),
      projectId: pid("default"),
      name: id,
      settled: false,
      settledAt: null,
      createdAt: tOlder,
      updatedAt: tSame,
    });
    const sources: ReadonlyArray<FeedSource> = [
      {
        board: mkBoard("alpha"),
        state: boardStateWith([
          makeCard("c2", { updatedAt: tSame, author: iid("a@1") }),
          makeCard("c1", { updatedAt: tSame, author: iid("a@1") }),
        ]),
      },
      {
        board: mkBoard("beta"),
        state: boardStateWith([
          makeCard("c1", { updatedAt: tSame, author: iid("a@1") }),
          makeCard("old", { updatedAt: tOlder, author: iid("a@1") }),
        ]),
      },
    ];

    const defaultView = recentFeed(sources, { limit: 2 });
    expect("nextCursor" in defaultView).toBe(false);
    expect(defaultView.items).toHaveLength(2);

    const walked: Array<string> = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page = recentFeed(sources, { limit: 1, cursor });
      walked.push(...page.items.map((i) => `${i.boardId}/${i.cardId}`));
      cursor = page.nextCursor ?? null;
    }
    expect(walked).toEqual(["alpha/c1", "alpha/c2", "beta/c1", "beta/old"]);

    const p1 = recentFeed(sources, { limit: 2, cursor: "" });
    expect(p1.items.map((i) => `${i.boardId}/${i.cardId}`)).toEqual(["alpha/c1", "alpha/c2"]);
    expect(p1.nextCursor).not.toBeNull();

    const p2 = recentFeed(sources, { limit: 2, cursor: p1.nextCursor! });
    expect(p2.items.map((i) => `${i.boardId}/${i.cardId}`)).toEqual(["beta/c1", "beta/old"]);
    expect(p2.nextCursor).toBeNull();
  });

  it("paginates traceView backwards with opt-in cursor while leaving default shape unchanged", () => {
    const steps: ReadonlyArray<TraceStep> = Array.from({ length: 5 }, (_, i) => ({
      kind: "message",
      title: `step-${i + 1}`,
    }));
    const defaultView = traceView(steps, { limit: 2 });
    expect("nextCursor" in defaultView).toBe(false);
    expect(defaultView.steps.map((s) => s.title)).toEqual(["step-4", "step-5"]);

    const p1 = traceView(steps, { limit: 2, cursor: "" });
    expect(p1.steps.map((s) => s.title)).toEqual(["step-4", "step-5"]);
    expect(p1.nextCursor).not.toBeNull();

    const p2 = traceView(steps, { limit: 2, cursor: p1.nextCursor! });
    expect(p2.steps.map((s) => s.title)).toEqual(["step-2", "step-3"]);
    expect(p2.nextCursor).not.toBeNull();

    const p3 = traceView(steps, { limit: 2, cursor: p2.nextCursor! });
    expect(p3.steps.map((s) => s.title)).toEqual(["step-1"]);
    expect(p3.nextCursor).toBeNull();
  });
});
