import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  humanCaller,
  makeCard,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeFakeHydrator,
  makeMark,
  makeXPostSnapshot,
  tid,
} from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import { baseVersionOf } from "../domain/board-ids.ts";
import type { CanvasFrame } from "../domain/canvas-shapes.ts";
import type { CardRecord } from "../domain/board.ts";
import { CaptureService } from "../ports/capture.ts";
import { BoardStore, type CommitCardInput } from "../ports/board-store.ts";
import type { XPostSnapshot } from "../ports/hydrator.ts";
import { ingestXPosts, placeNewCard } from "./ingest.ts";

const ingester: Caller = { ...agentCaller, scopes: new Set(["read", "write", "ingest"]) };

interface HarnessOptions {
  readonly cards?: ReadonlyArray<CardRecord>;
  readonly canvasFrames?: ReadonlyArray<CanvasFrame>;
  readonly xShot?: { readonly width: number; readonly height: number } | null;
}

const harness = (posts: ReadonlyArray<XPostSnapshot>, opts: HarnessOptions = {}) => {
  const git = makeFakeBoardStore({
    cards: opts.cards ?? [],
    canvasFrames: opts.canvasFrames ?? [],
    marks: [makeMark("m1", { seq: 1 })],
  });
  const commits: CommitCardInput[] = [];
  const recordingGit = Layer.succeed(BoardStore, {
    ...git.shape,
    commitCard: (input) => {
      commits.push(input);
      return git.shape.commitCard(input);
    },
  });
  const bus = makeFakeEventBus();
  const hydrator = makeFakeHydrator(posts);
  const capture = makeFakeCapture("ready", opts.xShot ?? null);
  const layer = Layer.mergeAll(recordingGit, bus.layer, hydrator.layer, capture.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { git, bus, hydrator, capture, commits, run, fail };
};

describe("control/ingest ingestXPosts", () => {
  it("keeps the post gutter to the right of a drawing on an otherwise empty board", async () => {
    const { run } = harness([makeXPostSnapshot("111")], {
      canvasFrames: [{ id: "map", name: "Map", x: 100, y: 0, w: 850, h: 560 }],
    });
    const result = await run(ingestXPosts({ refs: ["111"], idempotencyKey: "map" }, ingester));
    expect(result.cards[0]?.frame).toMatchObject({ x: 982, y: 40 });
  });

  it("commits valid refs as x-post cards and reports invalid refs", async () => {
    const { run, bus, hydrator, commits } = harness([makeXPostSnapshot("111"), makeXPostSnapshot("222")]);
    const result = await run(
      ingestXPosts(
        {
          refs: [
            "https://x.com/alice/status/111",
            "nope",
            "222",
            "https://twitter.com/alice/status/111",
            "http://twitter.com/alice/status/111",
            "https://evil.com/x.com/alice/status/111",
          ],
          idempotencyKey: "in1",
        },
        ingester,
      ),
    );
    expect(result.cards.map((c) => [c.id, c.kind, c.title, c.rev])).toEqual([
      ["x-111", "x-post", "@alice · 111", 1],
      ["x-222", "x-post", "@alice · 222", 1],
    ]);
    expect(result.cards[0]).not.toHaveProperty("userFeedback");
    expect(result.skippedInvalid).toEqual([
      "nope",
      "http://twitter.com/alice/status/111",
      "https://evil.com/x.com/alice/status/111",
    ]);
    expect(result.userFeedback.map((m) => m.id)).toEqual(["m1"]);
    expect(hydrator.calls).toEqual([
      { id: "111", includeThread: false },
      { id: "222", includeThread: false },
    ]);
    expect(commits.map((c) => [c.idempotencyKey, c.message, c.baseVersion])).toEqual([
      ["in1:111", "ingest https://x.com/alice/status/111", null],
      ["in1:222", "ingest https://x.com/alice/status/222", null],
    ]);
    expect(commits[0]?.request).toEqual({ post: "111", includeThreads: false });
    expect(JSON.parse(commits[0]?.content ?? "")).toEqual(makeXPostSnapshot("111"));
    expect(bus.log.map((e) => [e.type, e.cardId, e.instance])).toEqual([
      ["card.written", "x-111", "codex@vps-1"],
      ["card.written", "x-222", "codex@vps-1"],
    ]);
  });

  it("stores the 2x X shot on the snapshot and places new cards right of the rightmost card", async () => {
    const welcome = makeCard("welcome", { frame: { x: 0, y: 0, w: 640, h: 480, zIndex: 0 } });
    const { run, commits, capture } = harness([makeXPostSnapshot("111"), makeXPostSnapshot("222")], {
      cards: [welcome],
      xShot: { width: 598, height: 860 },
    });
    const result = await run(ingestXPosts({ refs: ["111", "222"], idempotencyKey: "s" }, ingester));
    expect(capture.xShots).toEqual(["111", "222"]);
    expect(JSON.parse(commits[0]?.content ?? "")).toEqual({
      ...makeXPostSnapshot("111"),
      snapshotUrl: "/a/x-111.png",
      snapshotWidth: 598,
      snapshotHeight: 860,
    });
    expect(result.cards.map((c) => c.frame)).toEqual([
      { x: 672, y: 40, w: 440, h: 633, zIndex: 0, heightMode: "fixed" },
      { x: 1144, y: 40, w: 440, h: 633, zIndex: 0, heightMode: "fixed" },
    ]);
  });

  it("hydrates threads on request and titles articles by their headline", async () => {
    const thread = [{ id: tid("12"), authorHandle: "bob", text: "next" }];
    const post = makeXPostSnapshot("11", { authorHandle: null, articleTitle: "Essay", thread });
    const plain = makeXPostSnapshot("13", { authorHandle: null });
    const { run, hydrator, commits } = harness([post, plain]);
    const result = await run(ingestXPosts({ refs: ["11", "13"], includeThreads: true, idempotencyKey: "k" }, ingester));
    expect(result.cards.map((c) => c.title)).toEqual(["Essay", "@unknown · 13"]);
    expect(commits[0]?.request).toEqual({ post: "11", includeThreads: true });
    expect(hydrator.calls.map((c) => c.includeThread)).toEqual([true, true]);
  });

  it("returns the stored card for an unchanged re-ingest and updates a changed post", async () => {
    const posts = new Map([["111", makeXPostSnapshot("111")]]);
    const { run, commits, bus } = harness([...posts.values()]);
    await run(ingestXPosts({ refs: ["111"], idempotencyKey: "a" }, ingester));
    const again = await run(ingestXPosts({ refs: ["111"], idempotencyKey: "b" }, ingester));
    expect(again.cards.map((c) => c.rev)).toEqual([1]);
    expect(commits).toHaveLength(1);
    expect(bus.log).toHaveLength(1);

    const edited = makeXPostSnapshot("111", { text: "edited" });
    const second = harness([edited]);
    await second.run(second.git.shape.commitCard({ ...commits[0]!, author: agentCaller.instance }));
    const updated = await second.run(ingestXPosts({ refs: ["111"], idempotencyKey: "c" }, ingester));
    const stored = await second.run(second.git.shape.getCard(commits[0]!.id));
    expect(stored?.content).toBe(JSON.stringify(edited, null, 2));
    expect(updated.cards).toMatchObject([{ rev: 2, baseVersion: stored?.baseVersion }]);
    expect(second.commits.at(-1)?.baseVersion).toBe(baseVersionOf(commits[0]?.content ?? ""));
  });

  it("finishes a retried ingest whose screenshot works only the second time", async () => {
    const posts = [makeXPostSnapshot("111"), makeXPostSnapshot("222")];
    const { git, run } = harness([posts[0]!]);
    const ingest = (refs: ReadonlyArray<string>) => ingestXPosts({ refs, idempotencyKey: "k" }, ingester);
    const [first] = (await run(ingest(["111"]))).cards;
    const retry = Layer.mergeAll(
      git.layer,
      makeFakeEventBus().layer,
      makeFakeHydrator(posts).layer,
      makeFakeCapture("ready", { width: 598, height: 860 }).layer,
    );
    const { cards } = await Effect.runPromise(Effect.provide(ingest(["111", "222"]), retry));
    expect(cards.map((card) => card.id)).toEqual(["x-111", "x-222"]);
    expect(cards[0]).toEqual(first);
  });

  it("keeps the stored frame when re-ingesting an existing card", async () => {
    const { run, commits, git } = harness([makeXPostSnapshot("111", { text: "new" })], {
      cards: [makeCard("x-111", { kind: "x-post", content: "{}", frame: { x: 5, y: 6, w: 7, h: 8, zIndex: 0 } })],
    });
    await run(ingestXPosts({ refs: ["111"], idempotencyKey: "r" }, ingester));
    expect(commits.map((c) => c.frame)).toEqual([undefined]);
    expect((await Effect.runPromise(git.shape.getCard(commits[0]!.id)))?.frame).toMatchObject({ x: 5, y: 6 });
  });

  it("400s with per-ref issues when no ref parses", async () => {
    const { fail, hydrator } = harness([]);
    const error = await fail(ingestXPosts({ refs: ["nope", "x.com/a"], idempotencyKey: "k" }, ingester));
    expect(error).toMatchObject({
      _tag: "BadRequestError",
      message: expect.stringContaining("Not a valid x.com URL or numeric tweet id."),
      issues: [
        { path: "refs[0]", message: "not an x.com status URL or tweet id: nope" },
        { path: "refs[1]", message: "not an x.com status URL or tweet id: x.com/a" },
      ],
    });
    expect(hydrator.calls).toEqual([]);
  });

  it("commits nothing when any hydration fails", async () => {
    const { fail, commits } = harness([makeXPostSnapshot("111")]);
    const error = await fail(ingestXPosts({ refs: ["111", "999"], idempotencyKey: "k" }, ingester));
    expect(error._tag).toBe("NotFoundError");
    expect(commits).toEqual([]);
  });

  it("403s without ingest scope", async () => {
    const { fail } = harness([]);
    expect((await fail(ingestXPosts({ refs: ["1"], idempotencyKey: "k" }, agentCaller)))._tag).toBe("ForbiddenError");
    const human = harness([makeXPostSnapshot("1")]);
    expect((await human.run(ingestXPosts({ refs: ["1"], idempotencyKey: "k" }, humanCaller))).cards).toHaveLength(1);
  });

  it("never passes an untrusted hydrated URL to browser capture and preserves valid X URLs", async () => {
    const captureUrls: string[] = [];
    const base = harness(
      [
        makeXPostSnapshot("111", { url: "http://127.0.0.1:4242/auth/approve" }),
        makeXPostSnapshot("222", { url: "https://x.com/alice/status/222" }),
      ],
      { xShot: { width: 598, height: 860 } },
    );
    const spyCapture = Layer.succeed(CaptureService, {
      ...base.capture.shape,
      captureXPost: (id, url, palette) => {
        captureUrls.push(url);
        return base.capture.shape.captureXPost(id, url, palette);
      },
    });
    const layer = Layer.mergeAll(base.git.layer, base.bus.layer, base.hydrator.layer, spyCapture);
    await Effect.runPromise(
      Effect.provide(ingestXPosts({ refs: ["111", "222"], idempotencyKey: "safe" }, ingester), layer),
    );
    expect(captureUrls).toEqual(["https://x.com/i/status/111", "https://x.com/alice/status/222"]);
  });
});

describe("control/ingest placeNewCard", () => {
  const at = (x: number, w: number) => ({ x, y: 300, w, h: 100 });

  it("starts at (60, 60) on an empty board with the no-shot fallback size", () => {
    expect(placeNewCard([], null)).toEqual({ x: 60, y: 60, w: 440, h: 300, zIndex: 0, heightMode: "auto" });
  });

  it("lands 32px right of the rightmost card edge at y 40", () => {
    expect(placeNewCard([at(900, 100), at(-50, 2000)], null)).toEqual({
      x: 1982,
      y: 40,
      w: 440,
      h: 300,
      zIndex: 0,
      heightMode: "auto",
    });
  });

  it("matches the shot aspect ratio at 440px wide, clamped to 240-680 and fixed", () => {
    expect(placeNewCard([], { url: "/a/x.png", width: 600, height: 450 })).toMatchObject({
      w: 440,
      h: 330,
      heightMode: "fixed",
    });
    expect(placeNewCard([], { url: "/a/x.png", width: 600, height: 100 })).toMatchObject({ h: 240 });
    expect(placeNewCard([], { url: "/a/x.png", width: 600, height: 2000 })).toMatchObject({ h: 680 });
  });
});
