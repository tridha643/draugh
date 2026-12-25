import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  agentCaller,
  cid,
  fakePng,
  humanCaller,
  iid,
  makeCard,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeMark,
} from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import { baseVersionOf } from "../domain/board-ids.ts";
import { forkCardId } from "../domain/card-meta.ts";
import { MAX_CARD_BYTES, PART_TEXT_CAP } from "../domain/limits.ts";
import { toApiErrorEnvelope } from "../ports/errors.ts";
import { BoardStore } from "../ports/board-store.ts";
import {
  WELCOME_CARD_HTML,
  deleteCard,
  editCard,
  forkCard,
  placeCard,
  revertCard,
  sendTestCard,
  setPalette,
  writeCard,
} from "./cards.ts";
import { getBoardSnapshot, getCardContentAt, getCardHistory, getCardPng, readCard } from "./card-reads.ts";

const harness = (seed: Parameters<typeof makeFakeBoardStore>[0] = {}) => {
  const git = makeFakeBoardStore(seed);
  const bus = makeFakeEventBus();
  const capture = makeFakeCapture();
  const layer = Layer.mergeAll(git.layer, bus.layer, capture.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { git, bus, capture, run, fail };
};

const readOnly: Caller = { kind: "agent", instance: iid("reader@vps-1"), scopes: new Set(["read"]) };
const noScopes: Caller = { kind: "agent", instance: iid("nobody@vps-1"), scopes: new Set() };

let keySeq = 0;
const put = (content: string, overrides: Partial<Parameters<typeof writeCard>[1]> = {}) => ({
  kind: "md" as const,
  content,
  baseVersion: null,
  idempotencyKey: `k${(keySeq += 1)}`,
  ...overrides,
});

const CLEAN_HTML = `<style>main { padding: 16px; border-radius: 3px; color: var(--ink); }</style><main>ok</main>`;
const DIRTY_HTML = `<style>\np { color: #123456; }\n</style><p>x</p>`;

it("requires write permission and checks the UTF-8 size of the entire edited card", async () => {
  const card = makeCard("doc", { content: "é!" });
  const { run, fail } = harness({ cards: [card] });
  const replace = (n: number, caller = agentCaller) =>
    editCard(
      card.id,
      {
        kind: card.kind,
        baseVersion: card.baseVersion,
        content: { oldText: "!", newText: "a".repeat(n) },
        idempotencyKey: "k",
      },
      caller,
    );
  expect(await fail(replace(1, readOnly))).toMatchObject({ _tag: "ForbiddenError" });
  expect(await fail(replace(MAX_CARD_BYTES - 1))).toMatchObject({ _tag: "PayloadTooLargeError" });
  expect((await run(replace(MAX_CARD_BYTES - 2))).view.rev).toBe(2);
});

describe("control/cards getBoardSnapshot", () => {
  it("returns card metadata and open marks without bodies", async () => {
    const { run } = harness({
      cards: [makeCard("a", { seq: 1 })],
      marks: [makeMark("m1", { seq: 2, target: { cardId: cid("a"), x: 0, y: 0, w: 1, h: 1 } })],
    });
    const view = await run(getBoardSnapshot({}, readOnly));
    expect(view.cards.map((c) => [c.id, c.openMarks])).toEqual([["a", 1]]);
    expect(view.openMarks.map((m) => m.id)).toEqual(["m1"]);
    expect(JSON.stringify(view)).not.toContain("<main>");
  });

  it("filters cards and open marks to seq > since", async () => {
    const { run } = harness({
      cards: [makeCard("a", { seq: 1 }), makeCard("b", { seq: 2 }), makeCard("c", { seq: 3 })],
      marks: [makeMark("m1", { seq: 1 }), makeMark("m2", { seq: 2 }), makeMark("m3", { seq: 4 })],
    });
    const view = await run(getBoardSnapshot({ since: 2 }, readOnly));
    expect(view.cards.map((c) => c.id)).toEqual(["c"]);
    expect(view.openMarks.map((m) => m.id)).toEqual(["m3"]);
    const all = await run(getBoardSnapshot({ since: 0 }, readOnly));
    expect(all.cards).toHaveLength(3);
  });

  it("403s without read scope", async () => {
    const { fail } = harness();
    const error = await fail(getBoardSnapshot({}, noScopes));
    expect(error._tag).toBe("ForbiddenError");
    expect(error.message).toContain(`Missing "read" scope for nobody@vps-1`);
  });
});

describe("control/cards readCard", () => {
  it("caps content at PART_TEXT_CAP unless raw", async () => {
    const long = "x".repeat(PART_TEXT_CAP + 5);
    const { run } = harness({ cards: [makeCard("a", { content: long })] });
    const capped = await run(readCard(cid("a"), {}, readOnly));
    expect(capped).toMatchObject({ truncated: true, totalBytes: long.length });
    expect(capped?.content).toHaveLength(PART_TEXT_CAP);
    const raw = await run(readCard(cid("a"), { raw: true }, readOnly));
    expect(raw?.content).toBe(long);
  });

  it("returns null for an unknown card and 403s without read scope", async () => {
    const { run, fail } = harness();
    expect(await run(readCard(cid("nope"), {}, readOnly))).toBeNull();
    expect((await fail(readCard(cid("nope"), {}, noScopes)))._tag).toBe("ForbiddenError");
  });
});

describe("control/cards writeCard", () => {
  it("commits, publishes card.written, and never echoes the body", async () => {
    const { run, bus } = harness();
    const view = await run(writeCard(cid("doc"), put("# hello"), agentCaller));
    expect(view).toEqual({
      id: "doc",
      kind: "md",
      title: "doc",
      url: "/v1/cards/doc",
      baseVersion: baseVersionOf("# hello"),
      rev: 1,
      seq: 1,
      frame: { x: 0, y: 0, w: 560, h: 140, zIndex: 0, heightMode: "auto" },
      userFeedback: [],
    });
    expect(bus.log).toEqual([
      {
        type: "card.written",
        instance: agentCaller.instance,
        authorKind: "agent",
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        seq: 1,
        cardId: "doc",
        markId: null,
      },
    ]);
  });

  it("keeps the stored title and passes commit message, frame, and edges through", async () => {
    const { run, git } = harness({ cards: [makeCard("doc", { title: "Spec", kind: "md" })] });
    const current = await run(git.shape.getCard(cid("doc")));
    const frame = { x: 5, y: 6, w: 7, h: 8, zIndex: 1 };
    const view = await run(
      writeCard(
        cid("doc"),
        put("v2", {
          baseVersion: current?.baseVersion ?? null,
          frame,
          edges: [{ from: cid("a"), to: cid("doc") }],
          commitMessage: "tighten",
        }),
        agentCaller,
      ),
    );
    expect(view).toMatchObject({ title: "Spec", rev: 2, frame });
    const [latest] = (await run(getCardHistory(cid("doc"), {}))) ?? [];
    expect(latest?.message).toBe("tighten");
    expect((await run(git.shape.snapshot())).edges).toEqual([{ from: "a", to: "doc" }]);
    const titled = await run(
      writeCard(cid("doc"), put("v3", { baseVersion: view.baseVersion, title: "New" }), agentCaller),
    );
    expect(titled.title).toBe("New");
    const [newest] = (await run(getCardHistory(cid("doc"), {}))) ?? [];
    expect(newest?.message).toBe("write doc");
  });

  it("places a new card without a frame at the end of the top row, or in its parent's fan-out column", async () => {
    const { run } = harness();
    const write = async (id: string, parent?: string) => {
      const edges = parent === undefined ? undefined : [{ from: cid(parent), to: cid(id) }];
      const view = await run(writeCard(cid(id), put(`# ${id}`, edges === undefined ? {} : { edges }), agentCaller));
      return [view.frame.x, view.frame.y];
    };
    expect(await write("a")).toEqual([0, 0]);
    expect(await write("b")).toEqual([680, 0]);
    expect(await write("b1", "b")).toEqual([1360, 0]);
    expect(await write("a1", "a")).toEqual([680, 260]);
    expect(await write("a2", "a")).toEqual([680, 520]);
    expect(await write("loose", "missing")).toEqual([2040, 0]);
    const created = await run(writeCard(cid("c"), put("# c", { idempotencyKey: "k-c" }), agentCaller));
    await write("d");
    const replayed = await run(writeCard(cid("c"), put("# c", { idempotencyKey: "k-c" }), agentCaller));
    expect(replayed).toMatchObject({ rev: 1, seq: created.seq, frame: created.frame });
  });

  it("keeps a revised card where it is when the revision omits its frame", async () => {
    const { run, git } = harness({ cards: [makeCard("a"), makeCard("doc", { kind: "md" })] });
    const before = await run(git.shape.getCard(cid("doc")));
    const view = await run(writeCard(cid("doc"), put("v2", { baseVersion: before?.baseVersion ?? null }), agentCaller));
    expect(view.frame).toEqual(before?.frame);
  });

  it("places the first card outside a drawing frame and honors an explicit position inside it", async () => {
    const { run } = harness({
      canvasFrames: [{ id: "map", name: "Map", x: 0, y: -20, w: 850, h: 560 }],
      canvasShapes: [{ id: "box", kind: "rect", seed: 1, x1: 80, y1: 105, x2: 260, y2: 185 }],
    });
    const root = await run(writeCard(cid("decision"), put("Wait"), agentCaller));
    expect(root.frame).toMatchObject({ x: 970, y: -20 });
    const frame = { x: 10, y: 200 };
    const inset = await run(writeCard(cid("inset"), put("Inside", { frame }), agentCaller));
    expect(inset.frame).toMatchObject(frame);
  });

  it("keeps branches and forks in the child column below unframed ink and agent primitives", async () => {
    const { run } = harness({
      cards: [makeCard("root")],
      canvasShapes: [{ id: "box", kind: "rect", seed: 1, x1: 880, y1: 210, x2: 780, y2: 20 }],
      agentPrimitives: [
        { id: "p", kind: "arrow", x: 1550, y: 500, w: -340, h: -120, author: agentCaller.instance, color: "#2f3cff" },
      ],
    });
    const edges = [{ from: cid("root"), to: cid("child") }];
    const child = await run(writeCard(cid("child"), put("Evidence", { edges }), agentCaller));
    expect(child.frame).toMatchObject({ x: 760, y: 620 });
    const fork = await run(forkCard({ sourceId: cid("root"), idempotencyKey: "fork" }, agentCaller));
    expect(fork.frame).toMatchObject({ x: 760, y: 880 });
  });

  it("places a grandchild past a full column, never back under its grandparent", async () => {
    const at = (x: number, h: number) => ({ frame: { x, y: 0, w: 640, h, zIndex: 1 } });
    const cards = [makeCard("root", at(0, 400)), makeCard("mid", at(760, 400)), makeCard("wall", at(1520, 1900))];
    const { run } = harness({ cards, edges: [{ from: cid("root"), to: cid("mid") }] });
    const edges = [{ from: cid("mid"), to: cid("leaf") }];
    const leaf = await run(writeCard(cid("leaf"), put("Leaf", { edges }), agentCaller));
    expect(leaf.frame.x).toBeGreaterThan(1520 + 640);
  });

  it("rejects non-tree edges on writeCard and placeCard while allowing reparenting", async () => {
    const { run, fail, git } = harness({ cards: [makeCard("a"), makeCard("b"), makeCard("c")] });
    await run(placeCard(cid("b"), { edges: [{ from: cid("a"), to: cid("b") }] }, agentCaller));
    expect(await fail(placeCard(cid("a"), { edges: [{ from: cid("b"), to: cid("a") }] }, agentCaller))).toMatchObject({
      _tag: "BadRequestError",
      message: "lineage edges must form a tree: adding b -> a creates a cycle",
    });
    await run(placeCard(cid("b"), { edges: [{ from: cid("c"), to: cid("b") }] }, agentCaller));
    expect((await run(git.shape.snapshot())).edges).toEqual([{ from: "c", to: "b" }]);
    const current = await run(git.shape.getCard(cid("a")));
    expect(
      await fail(
        writeCard(
          cid("a"),
          put("v2", {
            baseVersion: current?.baseVersion ?? null,
            edges: [
              { from: cid("b"), to: cid("a") },
              { from: cid("c"), to: cid("a") },
            ],
          }),
          agentCaller,
        ),
      ),
    ).toMatchObject({
      _tag: "BadRequestError",
      message: "lineage edges must form a tree: card a already has parent b",
    });
  });

  it("409s on a stale baseVersion with the current version", async () => {
    const { fail } = harness({ cards: [makeCard("doc")] });
    const error = await fail(writeCard(cid("doc"), put("v2", { baseVersion: baseVersionOf("old") }), agentCaller));
    expect(error).toMatchObject({ _tag: "ConflictError", currentBaseVersion: baseVersionOf("<main>doc</main>") });
  });

  it("delivers feedback on a write and retry without reading a full Board", async () => {
    const { run, git, bus } = harness({ marks: [makeMark("m1")] });
    const reads = vi.spyOn(git.shape, "snapshot");
    const request = put("initial");
    expect((await run(writeCard(cid("doc"), request, agentCaller))).userFeedback).toMatchObject([{ id: "m1" }]);
    await run(git.shape.seedMark(makeMark("m2")));
    expect((await run(writeCard(cid("doc"), request, agentCaller))).userFeedback).toMatchObject([{ id: "m2" }]);
    expect(bus.log.map((e) => e.type)).toEqual(["card.written"]);
    expect(reads).not.toHaveBeenCalled();
  });

  it("replays an Idempotency-Key with the same payload and 409s on a different payload", async () => {
    const { run, fail, bus } = harness();
    const first = await run(writeCard(cid("doc"), put("a", { idempotencyKey: "k1" }), agentCaller));
    const replay = await run(writeCard(cid("doc"), put("a", { idempotencyKey: "k1" }), agentCaller));
    expect(replay).toMatchObject({ rev: 1, seq: first.seq, baseVersion: first.baseVersion });
    const error = await fail(writeCard(cid("doc"), put("b", { idempotencyKey: "k1" }), agentCaller));
    expect(error._tag).toBe("ConflictError");
    expect(bus.log.map((e) => e.seq)).toEqual([1]);
  });

  it("413s when UTF-8 bytes exceed MAX_CARD_BYTES, before commit", async () => {
    const { run, fail, git } = harness();
    const multibyte = "é".repeat(MAX_CARD_BYTES / 2 + 1);
    const error = await fail(writeCard(cid("doc"), put(multibyte, { kind: "html" }), agentCaller));
    expect(error._tag).toBe("PayloadTooLargeError");
    expect(error.message).toContain(`${MAX_CARD_BYTES + 2} bytes`);
    expect(toApiErrorEnvelope(error).error.code).toBe("payload_too_large");
    expect(await run(git.shape.getCard(cid("doc")))).toBeNull();
    const exact = await run(writeCard(cid("doc"), put("a".repeat(MAX_CARD_BYTES)), humanCaller));
    expect(exact.rev).toBe(1);
  });

  it("commits arbitrary html and optional Sideshow kits without blocking lint", async () => {
    const { run, git } = harness();
    const first = await run(
      writeCard(cid("a"), put(DIRTY_HTML, { kind: "html", kits: ["issues", "issues"] }), agentCaller),
    );
    expect(first.kind).toBe("html");
    expect((await run(git.shape.getCard(cid("a"))))?.kits).toEqual(["issues"]);
    const kept = await run(
      writeCard(cid("a"), put(CLEAN_HTML, { kind: "html", baseVersion: first.baseVersion }), agentCaller),
    );
    expect((await run(git.shape.getCard(cid("a"))))?.kits).toEqual(["issues"]);
    await run(
      writeCard(cid("a"), put(CLEAN_HTML, { kind: "html", baseVersion: kept.baseVersion, kits: [] }), agentCaller),
    );
    expect((await run(git.shape.getCard(cid("a"))))?.kits).toBeUndefined();
  });

  it("commits render hints for the card's kind and keeps them when an update omits them", async () => {
    const { run, git } = harness();
    const first = await run(
      writeCard(cid("t"), put("ok", { kind: "terminal", meta: { cols: 90, language: "ts" } }), agentCaller),
    );
    expect((await run(git.shape.getCard(cid("t"))))?.meta).toEqual({ cols: 90 });
    await run(writeCard(cid("t"), put("ok 2", { kind: "terminal", baseVersion: first.baseVersion }), agentCaller));
    expect((await run(git.shape.getCard(cid("t"))))?.meta).toEqual({ cols: 90 });
  });

  it("403s without write scope", async () => {
    const { fail } = harness();
    expect((await fail(writeCard(cid("a"), put("x"), readOnly))).message).toContain(`"write" scope`);
  });
});

describe("control/cards delivered-once userFeedback", () => {
  it("delivers a human mark on the first write, nothing on the second, and a new mark on the third", async () => {
    const { run, git, bus } = harness({ marks: [makeMark("m1", { seq: 1 })] });
    const first = await run(writeCard(cid("a"), put("1", { idempotencyKey: "w1" }), agentCaller));
    expect(first.userFeedback?.map((m) => m.id)).toEqual(["m1"]);
    expect(await run(bus.shape.feedbackCursor(agentCaller.instance))).toBe(1);
    const second = await run(writeCard(cid("b"), put("2", { idempotencyKey: "w2" }), agentCaller));
    expect(second.userFeedback).toEqual([]);
    await run(git.shape.seedMark(makeMark("m2")));
    const third = await run(writeCard(cid("c"), put("3", { idempotencyKey: "w3" }), agentCaller));
    expect(third.userFeedback?.map((m) => m.id)).toEqual(["m2"]);
    const other = await run(writeCard(cid("d"), put("4"), { ...agentCaller, instance: iid("claude@mac") }));
    expect(other.userFeedback?.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("skips resolved marks, the caller's own marks, and marks it already acked", async () => {
    const reply = { instance: agentCaller.instance, status: "seen" as const, body: null, commitSha: null, at: "t" };
    const { run, bus } = harness({
      marks: [
        makeMark("m1", { seq: 3, status: "resolved" }),
        makeMark("m2", { seq: 2, author: agentCaller.instance }),
        makeMark("m3", { seq: 4, replies: [reply] }),
        makeMark("m4", { seq: 5 }),
        makeMark("m5", { seq: 1 }),
      ],
    });
    const view = await run(writeCard(cid("a"), put("1"), agentCaller));
    expect(view.userFeedback?.map((m) => m.id)).toEqual(["m5", "m4"]);
    expect(await run(bus.shape.feedbackCursor(agentCaller.instance))).toBe(5);
  });

  it("skips marks at or below the cursor and leaves it alone when nothing is new", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1 })] });
    await run(bus.shape.advanceFeedbackCursor(agentCaller.instance, 7));
    const view = await run(writeCard(cid("a"), put("1"), agentCaller));
    expect(view.userFeedback).toEqual([]);
    expect(await run(bus.shape.feedbackCursor(agentCaller.instance))).toBe(7);
  });
});

describe("control/cards placeCard", () => {
  it("merges the frame, publishes card.placed, and drains feedback", async () => {
    const { run, bus } = harness({ cards: [makeCard("a")], marks: [makeMark("m1", { seq: 1 })] });
    const view = await run(placeCard(cid("a"), { x: 40, zIndex: 2 }, agentCaller));
    expect(view).toMatchObject({ frame: { x: 40, y: 0, w: 640, h: 480, zIndex: 2 }, seq: 2 });
    expect(view?.userFeedback?.map((m) => m.id)).toEqual(["m1"]);
    expect(bus.log.map((e) => [e.type, e.cardId, e.seq])).toEqual([["card.placed", "a", 2]]);
  });

  it("locks the height when h is patched without a heightMode, and honors an explicit one", async () => {
    const auto = { x: 0, y: 0, w: 560, h: 200, zIndex: 0, heightMode: "auto" } as const;
    const { run } = harness({ cards: [makeCard("a", { frame: auto }), makeCard("b", { frame: auto })] });
    expect((await run(placeCard(cid("a"), { h: 300, reason: "manual" }, humanCaller)))?.frame).toEqual({
      ...auto,
      h: 300,
      heightMode: "fixed",
    });
    expect((await run(placeCard(cid("b"), { h: 320, heightMode: "auto" }, humanCaller)))?.frame).toEqual({
      ...auto,
      h: 320,
    });
    expect((await run(placeCard(cid("b"), { x: 9 }, humanCaller)))?.frame).toEqual({ ...auto, x: 9, h: 320 });
  });

  it("syncs autofit heights without feedback, publishing only when the height moved", async () => {
    const auto = { x: 0, y: 0, w: 560, h: 202, zIndex: 0, heightMode: "auto" } as const;
    const { run, bus } = harness({ cards: [makeCard("a", { kind: "md", frame: auto })], marks: [makeMark("m1")] });
    const autofit = (h?: number) =>
      run(placeCard(cid("a"), { ...(h === undefined ? {} : { h }), reason: "autofit" }, humanCaller));
    expect(await autofit(203)).toMatchObject({ frame: { h: 202 } });
    expect(await autofit()).toMatchObject({ frame: { h: 202 } });
    expect(bus.log).toEqual([]);
    const grown = await autofit(205);
    expect(grown).toMatchObject({ frame: { ...auto, h: 208 }, seq: 2 });
    expect(grown).not.toHaveProperty("userFeedback");
    expect(await autofit(212)).toMatchObject({ frame: { h: 212 }, seq: 3 });
    expect(bus.log.map((e) => [e.type, e.cardId, e.seq])).toEqual([
      ["card.placed", "a", 2],
      ["card.placed", "a", 3],
    ]);
    expect(await run(placeCard(cid("nope"), { h: 300, reason: "autofit" }, humanCaller))).toBeNull();
  });

  it("returns null for an unknown card without publishing, and 403s without write", async () => {
    const { run, fail, bus } = harness();
    expect(await run(placeCard(cid("nope"), { x: 1 }, agentCaller))).toBeNull();
    expect(bus.log).toEqual([]);
    expect((await fail(placeCard(cid("nope"), {}, readOnly)))._tag).toBe("ForbiddenError");
  });
});

describe("control/cards deleteCard", () => {
  it("lets humans delete a card with its edges and publishes card.deleted", async () => {
    const { run, bus, git } = harness({ cards: [makeCard("a"), makeCard("b")] });
    await run(placeCard(cid("b"), { edges: [{ from: cid("a"), to: cid("b") }] }, agentCaller));
    bus.log.length = 0;
    expect(await run(deleteCard(cid("a"), humanCaller))).toEqual({ deleted: true, seq: 3 });
    const snap = await run(git.shape.snapshot());
    expect(snap.cards.map((c) => c.id)).toEqual(["b"]);
    expect(snap.edges).toEqual([]);
    expect(bus.log).toEqual([
      expect.objectContaining({ type: "card.deleted", seq: 3, cardId: "a", markId: null, instance: "tri@mac" }),
    ]);
  });

  it("404s for an unknown card without publishing, and 403s for agents", async () => {
    const { fail, bus, git } = harness({ cards: [makeCard("a")] });
    expect(await fail(deleteCard(cid("nope"), humanCaller))).toMatchObject({
      _tag: "NotFoundError",
      message: "card nope not found",
    });
    expect(await fail(deleteCard(cid("a"), agentCaller))).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may delete cards.",
    });
    expect(bus.log).toEqual([]);
    expect((await Effect.runPromise(git.shape.snapshot())).cards).toHaveLength(1);
  });
});

describe("control/cards getCardHistory", () => {
  it("defaults to 20 revisions, newest first, and honors limit", async () => {
    const { run } = harness();
    let baseVersion = null;
    for (let i = 0; i < 21; i += 1) {
      baseVersion = (
        await run(writeCard(cid("a"), put(`v${i}`, { baseVersion, idempotencyKey: `h${i}` }), agentCaller))
      ).baseVersion;
    }
    const history = await run(getCardHistory(cid("a"), {}));
    expect(history).toHaveLength(20);
    expect(history?.[0]?.rev).toBe(21);
    expect(await run(getCardHistory(cid("a"), { limit: 2 }))).toHaveLength(2);
    expect(await run(getCardHistory(cid("nope"), {}))).toBeNull();
  });
});

describe("control/cards getCardContentAt", () => {
  it("reads a card's content at an older commit and null for an unknown card or commit", async () => {
    const { run } = harness();
    const v1 = await run(writeCard(cid("a"), put("first"), agentCaller));
    await run(writeCard(cid("a"), put("second", { baseVersion: v1.baseVersion }), agentCaller));
    const [head, first] = (await run(getCardHistory(cid("a"), {}))) ?? [];
    expect(await run(getCardContentAt(cid("a"), first?.sha ?? ""))).toBe("first");
    expect(await run(getCardContentAt(cid("a"), head?.sha ?? ""))).toBe("second");
    expect(await run(getCardContentAt(cid("a"), "deadbeef"))).toBeNull();
    expect(await run(getCardContentAt(cid("nope"), first?.sha ?? ""))).toBeNull();
  });

  it("never hands the store a rev that is not a commit SHA", async () => {
    const store = { ...makeFakeBoardStore().shape, contentAt: () => Effect.succeed("from git") };
    const read = (sha: string) =>
      Effect.runPromise(Effect.provide(getCardContentAt(cid("a"), sha), Layer.succeed(BoardStore, store)));
    expect(await read("abcdef1")).toBe("from git");
    expect(await read("HEAD")).toBeNull();
    expect(await read("--output=x")).toBeNull();
    expect(await read("99")).toBeNull();
  });
});

describe("control/cards revertCard", () => {
  it("reverts to a prior commit, publishes card.reverted, and drains feedback", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1 })] });
    const v1 = await run(
      writeCard(cid("a"), put("one", { idempotencyKey: "r1" }), { ...agentCaller, instance: iid("x@y") }),
    );
    await run(
      writeCard(cid("a"), put("two", { baseVersion: v1.baseVersion, idempotencyKey: "r2" }), {
        ...agentCaller,
        instance: iid("x@y"),
      }),
    );
    const [, first] = (await run(getCardHistory(cid("a"), {}))) ?? [];
    const view = await run(
      revertCard({ cardId: cid("a"), targetSha: first?.sha ?? "", idempotencyKey: "rv" }, agentCaller),
    );
    expect(view).toMatchObject({ id: "a", rev: 3 });
    expect(view.baseVersion).not.toBe(v1.baseVersion);
    expect(await run(readCard(cid("a"), {}, readOnly))).toMatchObject({
      content: "one",
      baseVersion: view.baseVersion,
    });
    expect(view.userFeedback?.map((m) => m.id)).toEqual(["m1"]);
    expect(bus.log.at(-1)).toMatchObject({ type: "card.reverted", cardId: "a", seq: view.seq });
  });

  it("replays a revert's Idempotency-Key without publishing card.reverted again", async () => {
    const { run, bus } = harness();
    await run(writeCard(cid("a"), put("one", { idempotencyKey: "r1" }), agentCaller));
    const [first] = (await run(getCardHistory(cid("a"), {}))) ?? [];
    const req = { cardId: cid("a"), targetSha: first?.sha ?? "", idempotencyKey: "rv" };
    const view = await run(revertCard(req, agentCaller));
    expect(await run(revertCard(req, agentCaller))).toMatchObject({ seq: view.seq, rev: view.rev });
    expect(bus.log.map((e) => [e.type, e.seq])).toEqual([
      ["card.written", 1],
      ["card.reverted", 2],
    ]);
  });

  it("404s for an unknown revision with a card_history hint, and 403s without write", async () => {
    const { fail } = harness({ cards: [makeCard("a")] });
    const error = await fail(revertCard({ cardId: cid("a"), targetSha: "abcdef1", idempotencyKey: "k" }, agentCaller));
    expect(error).toMatchObject({
      _tag: "NotFoundError",
      message: "Card a has no revision abcdef1. Call card_history first.",
    });
    const forbidden = await fail(revertCard({ cardId: cid("a"), targetSha: "abcdef1", idempotencyKey: "k" }, readOnly));
    expect(forbidden._tag).toBe("ForbiddenError");
  });
});

describe("control/cards sendTestCard", () => {
  it("leaves the drawing visible when sending the welcome card", async () => {
    const { run } = harness({
      canvasShapes: [{ id: "r", kind: "rect", seed: 1, x1: 0, y1: 0, x2: 40, y2: 640, rotation: Math.atan2(-4, -3) }],
    });
    const { frame } = await run(sendTestCard(agentCaller));
    expect(frame.x).toBeCloseTo(408);
    expect(frame.y).toBeCloseTo(112);
  });

  it("ships a welcome card using the Sideshow semantic theme tokens", () => {
    expect(WELCOME_CARD_HTML).toContain("var(--color-text-primary)");
    expect(WELCOME_CARD_HTML).toContain("var(--color-background-secondary)");
  });

  it("creates the welcome card once and reuses it for every later caller", async () => {
    const { run, bus } = harness({ marks: [makeMark("m1", { seq: 1 })] });
    const first = await run(sendTestCard(agentCaller));
    expect(first).toMatchObject({ id: "welcome", kind: "html", title: "Welcome", rev: 1 });
    const [created] = (await run(getCardHistory(cid("welcome"), {}))) ?? [];
    expect(created?.message).toBe("send test card");
    expect(first.userFeedback?.map((m) => m.id)).toEqual(["m1"]);
    const again = await run(sendTestCard(agentCaller));
    expect(again).toEqual({ ...first, userFeedback: [] });
    const other = await run(sendTestCard({ ...agentCaller, instance: iid("claude@mac") }));
    expect(other).toMatchObject({
      rev: 1,
      baseVersion: first.baseVersion,
      userFeedback: [expect.objectContaining({ id: "m1" })],
    });
    expect(bus.log.map((e) => [e.type, e.cardId])).toEqual([["card.written", "welcome"]]);
  });

  it("403s without write scope", async () => {
    const { fail } = harness();
    expect((await fail(sendTestCard(readOnly)))._tag).toBe("ForbiddenError");
  });
});

describe("control/cards setPalette", () => {
  it("lets humans switch the palette and publishes palette.changed", async () => {
    const { run, bus, git } = harness();
    expect(await run(setPalette({ palette: "black" }, humanCaller))).toEqual({ palette: "black", seq: 1 });
    expect((await run(git.shape.snapshot())).palette).toBe("black");
    expect(bus.log).toEqual([expect.objectContaining({ type: "palette.changed", seq: 1, cardId: null, markId: null })]);
  });

  it("403s for agents", async () => {
    const { fail } = harness();
    const error = await fail(setPalette({ palette: "light" }, agentCaller));
    expect(error).toMatchObject({ _tag: "ForbiddenError", message: "Only humans may change the palette." });
  });
});

describe("control/cards getCardPng", () => {
  it("renders the card in the active palette, null when missing, 503 when capture is offline", async () => {
    const { run, fail, capture } = harness({ cards: [makeCard("a")] });
    expect(await run(getCardPng(cid("a")))).toEqual(fakePng("card:a:night"));
    expect(await run(getCardPng(cid("a"), { scale: 0.5 }))).toEqual(fakePng("card:a:night@0.5"));
    expect(await run(getCardPng(cid("a"), { palette: "peach" }))).toEqual(fakePng("card:a:peach"));
    await run(getCardPng(cid("a"), { size: { w: 123, h: 456 } }));
    const { w, h } = makeCard("a").frame;
    expect(capture.cardSizes).toEqual([...Array.from({ length: 3 }, () => `${w}x${h}`), "123x456"]);
    expect(await run(getCardPng(cid("nope")))).toBeNull();
    capture.status = "offline";
    expect((await fail(getCardPng(cid("a"))))._tag).toBe("UnavailableError");
  });
});

describe("control/cards forkCard", () => {
  const source = makeCard("hero", {
    kind: "html",
    title: "Hero",
    content: DIRTY_HTML,
    kits: ["issues"],
    frame: { x: 10, y: 20, w: 300, h: 200, zIndex: 2 },
  });
  const code = makeCard("snippet", { kind: "code", content: "x", meta: { language: "ts", lineStart: 4 } });

  it("inherits the source's render hints unless the fork overrides them", async () => {
    const { run, git } = harness({ cards: [code] });
    await run(forkCard({ sourceId: cid("snippet"), id: cid("snippet-a"), idempotencyKey: "m1" }, agentCaller));
    expect((await run(git.shape.getCard(cid("snippet-a"))))?.meta).toEqual({ language: "ts", lineStart: 4 });
    await run(
      forkCard(
        { sourceId: cid("snippet"), id: cid("snippet-b"), meta: { language: "py" }, idempotencyKey: "m2" },
        agentCaller,
      ),
    );
    expect((await run(git.shape.getCard(cid("snippet-b"))))?.meta).toEqual({ language: "py" });
  });

  it("copies the source beside it with a lineage edge, publishes card.written, and replays the key", async () => {
    const { run, git, bus } = harness({ cards: [source] });
    const view = await run(forkCard({ sourceId: cid("hero"), idempotencyKey: "f1" }, agentCaller));
    const id = forkCardId(cid("hero"), agentCaller.instance, "f1");
    expect(view).toMatchObject({
      id,
      kind: "html",
      title: "Hero variant",
      frame: { x: 430, y: 20, w: 300, h: 200, zIndex: 2 },
      userFeedback: [],
    });
    expect(await run(git.shape.getCard(id))).toMatchObject({ content: DIRTY_HTML, kits: ["issues"] });
    expect((await run(git.shape.snapshot())).edges).toEqual([{ from: "hero", to: id }]);
    expect(bus.log.map((e) => [e.type, e.cardId])).toEqual([["card.written", id]]);
    const [latest] = (await run(getCardHistory(id, {}))) ?? [];
    expect(latest?.message).toBe(`fork hero -> ${id}`);
    const replay = await run(forkCard({ sourceId: cid("hero"), idempotencyKey: "f1" }, agentCaller));
    expect(replay).toMatchObject({ id, rev: 1, seq: view.seq });
    const second = await run(forkCard({ sourceId: cid("hero"), idempotencyKey: "f1b" }, agentCaller));
    expect(second.frame).toMatchObject({ x: 430, y: 340 });
  });

  it("honors id, title, frame, content, kits, and commit message overrides", async () => {
    const { run, git } = harness({ cards: [source] });
    const frame = { x: 0, y: 900, w: 10, h: 10, zIndex: 0 };
    const view = await run(
      forkCard(
        {
          sourceId: cid("hero"),
          id: cid("hero-b"),
          title: "B",
          content: CLEAN_HTML,
          kits: ["slides"],
          frame,
          commitMessage: "try b",
          idempotencyKey: "f2",
        },
        agentCaller,
      ),
    );
    expect(view).toMatchObject({ id: "hero-b", title: "B", frame });
    expect(await run(git.shape.getCard(cid("hero-b")))).toMatchObject({ content: CLEAN_HTML, kits: ["slides"] });
    const [latest] = (await run(getCardHistory(cid("hero-b"), {}))) ?? [];
    expect(latest?.message).toBe("try b");
  });

  it("commits overridden html without blocking lint and 413s oversize content", async () => {
    const { run, fail } = harness({ cards: [source] });
    const agent = await run(
      forkCard({ sourceId: cid("hero"), content: DIRTY_HTML, idempotencyKey: "f3" }, agentCaller),
    );
    expect(agent.rev).toBe(1);
    const big = await fail(
      forkCard({ sourceId: cid("hero"), content: "a".repeat(MAX_CARD_BYTES + 1), idempotencyKey: "f5" }, agentCaller),
    );
    expect(big._tag).toBe("PayloadTooLargeError");
  });

  it("404s for an unknown source and 403s without write scope", async () => {
    const { fail, bus } = harness();
    const missing = await fail(forkCard({ sourceId: cid("nope"), idempotencyKey: "f6" }, agentCaller));
    expect(missing).toMatchObject({ _tag: "NotFoundError", message: "card nope not found" });
    expect((await fail(forkCard({ sourceId: cid("nope"), idempotencyKey: "f7" }, readOnly))).message).toContain(
      `"write" scope`,
    );
    expect(bus.log).toEqual([]);
  });
});
