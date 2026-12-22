import { PassThrough } from "node:stream";
import { Effect, Exit, Layer, Scope } from "effect";
import { describe, expect, it } from "vitest";
import { makeEventBus } from "../src/adapters/events/bus.ts";
import { isAllowedWebhookUrl } from "../src/domain/webhooks.ts";
import { httpBoardClient } from "../src/adapters/http/client.ts";
import { runChannel } from "../src/adapters/mcp/channel.ts";
import { serveLines } from "../src/adapters/mcp/server.ts";
import { uploadAsset, type AssetPolicy } from "../src/control/assets.ts";
import { connectCards } from "../src/control/canvas.ts";
import { deleteCard, forkCard, getCardHistory, placeCard, revertCard, writeCard } from "../src/control/cards.ts";
import { restoreBoard } from "../src/control/history.ts";
import { ackMark, createMark, resolveMark, submitFeedback, updateMark } from "../src/control/marks.ts";
import type { Caller, DeskEvent } from "../src/domain/api.ts";
import type { CardId, Edge, MarkId } from "../src/domain/board.ts";
import { decodeDeskEnv } from "../src/domain/env.ts";
import { channelNotice, isChannelEvent, webhookEventOf } from "../src/domain/events.ts";
import { ConflictError } from "../src/ports/errors.ts";
import type { CaptureService } from "../src/ports/capture.ts";
import { EventBus, type EventBusShape } from "../src/ports/events.ts";
import type { BoardStore } from "../src/ports/board-store.ts";
import {
  agentCaller,
  bid,
  cid,
  humanCaller,
  iid,
  makeCard,
  makeFakeAssetStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  recordingFetch,
  webhookReg,
} from "./fakes.ts";
import { array, arb, forAll, int, oneOf, pair, type Arb } from "./prop.ts";

const IDS = ["a", "b", "c", "d", "e"] as const;
const cardId = oneOf(IDS);
const otherAgent: Caller = { ...agentCaller, instance: iid("claude@mac") };

/** Fake board store + chosen bus + capture, with a runner that turns failures into `Result`s. */
const board = (bus: Layer.Layer<EventBus> = makeFakeEventBus().layer, cards: ReadonlyArray<string> = IDS) => {
  const git = makeFakeBoardStore({ cards: cards.map((id) => makeCard(id, { seq: 0 })) });
  const layer = Layer.mergeAll(git.layer, bus, makeFakeCapture().layer);
  const attempt = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.result(Effect.provide(effect, layer)));
  const snapshot = () => Effect.runPromise(git.shape.snapshot());
  return { git, attempt, snapshot };
};

// ── Tree-edge forest ────────────────────────────────────────────────────────

type EdgeOp =
  | { readonly op: "connect" | "disconnect"; readonly from: string; readonly to: string }
  | { readonly op: "write" | "place"; readonly id: string; readonly edges: ReadonlyArray<readonly [string, string]> }
  | { readonly op: "delete" | "fork"; readonly id: string };

const edgePairs = array(pair(cardId, cardId), 3);
const edgeOp: Arb<EdgeOp> = arb<EdgeOp>((rng) => {
  const kind = oneOf(["connect", "disconnect", "write", "place", "delete", "fork"] as const).gen(rng);
  if (kind === "connect" || kind === "disconnect") return { op: kind, from: cardId.gen(rng), to: cardId.gen(rng) };
  if (kind === "write" || kind === "place") return { op: kind, id: cardId.gen(rng), edges: edgePairs.gen(rng) };
  return { op: kind, id: cardId.gen(rng) };
});

const toEdges = (pairs: ReadonlyArray<readonly [string, string]>): ReadonlyArray<Edge> =>
  pairs.map(([from, to]) => ({ from: cid(from), to: cid(to) }));

/** No self-loops, no duplicate `from -> to`, at most one parent per card, and no cycles. */
const assertForest = (edges: ReadonlyArray<Edge>): void => {
  const keys = edges.map((e) => `${e.from}->${e.to}`);
  expect(new Set(keys).size, `duplicate edge in ${keys.join(", ")}`).toBe(keys.length);
  const parent = new Map<string, string>();
  for (const e of edges) {
    expect(e.from, "self-loop").not.toBe(e.to);
    expect(parent.has(e.to), `${e.to} has two parents in ${keys.join(", ")}`).toBe(false);
    parent.set(e.to, e.from);
  }
  for (const start of parent.keys()) {
    const seen = new Set<string>();
    for (let at: string | undefined = start; at !== undefined; at = parent.get(at)) {
      expect(seen.has(at), `cycle through ${at} in ${keys.join(", ")}`).toBe(false);
      seen.add(at);
    }
  }
};

const runEdgeOp = async (b: ReturnType<typeof board>, op: EdgeOp, step: number): Promise<void> => {
  switch (op.op) {
    case "connect":
    case "disconnect":
      await b.attempt(connectCards({ from: cid(op.from), to: cid(op.to), action: op.op }, agentCaller));
      return;
    case "write": {
      const current = await Effect.runPromise(b.git.shape.getCard(cid(op.id)));
      const req = { kind: "md", content: `v${step}`, baseVersion: current?.baseVersion ?? null } as const;
      await b.attempt(
        writeCard(cid(op.id), { ...req, idempotencyKey: `w${step}`, edges: toEdges(op.edges) }, agentCaller),
      );
      return;
    }
    case "place":
      await b.attempt(placeCard(cid(op.id), { x: step, edges: toEdges(op.edges) }, humanCaller));
      return;
    case "delete":
      await b.attempt(deleteCard(cid(op.id), humanCaller));
      return;
    case "fork":
      await b.attempt(forkCard({ sourceId: cid(op.id), idempotencyKey: `f${step}` }, agentCaller));
  }
};

describe("invariant: lineage edges stay a forest", () => {
  it("survives any interleaving of connect, disconnect, write, place, delete, and fork", async () => {
    await forAll("tree-edges", array(edgeOp, 14), async (ops) => {
      const b = board();
      for (const [step, op] of ops.entries()) {
        await runEdgeOp(b, op, step);
        assertForest((await b.snapshot()).edges);
      }
    });
  });
});

// ── Monotonic seq + optimistic concurrency ──────────────────────────────────

const pickOf = <T>(xs: ReadonlyArray<T>, i: number): T | undefined => xs[i % Math.max(1, xs.length)];

const SEQ_KINDS = [
  "write",
  "stale",
  "create",
  "reuse",
  "revert",
  "place",
  "replay",
  "note",
  "mark",
  "ack",
  "resolve",
  "edit",
  "submit",
  "restore",
] as const;

interface SeqOp {
  readonly op: (typeof SEQ_KINDS)[number];
  readonly id: string;
}

const seqOp: Arb<SeqOp> = arb((rng) => ({ op: oneOf(SEQ_KINDS).gen(rng), id: oneOf(["a", "b", "z"]).gen(rng) }));

interface Sent {
  readonly id: CardId;
  readonly req: Parameters<typeof writeCard>[1];
  readonly view: unknown;
}

/** A model of what the property has sent so far: the last fresh write (to replay) and every version seen per card. */
interface SeqModel {
  last: Sent | null;
  readonly versions: Map<string, string[]>;
  readonly marks: MarkId[];
}

interface SeqStep {
  readonly b: ReturnType<typeof board>;
  readonly model: SeqModel;
  readonly id: CardId;
  readonly step: number;
}

const withoutFeedback = (view: object): object => {
  const { userFeedback: _drop, ...rest } = view as { readonly userFeedback?: unknown };
  return rest;
};

const currentCard = ({ b, id }: SeqStep) => Effect.runPromise(b.git.shape.getCard(id));

const freshWrite = async (ctx: SeqStep) => {
  const current = await currentCard(ctx);
  const baseVersion = current?.baseVersion ?? null;
  const req = { kind: "md", content: `v${ctx.step}`, baseVersion, idempotencyKey: `k${ctx.step}` } as const;
  const result = await ctx.b.attempt(writeCard(ctx.id, req, agentCaller));
  if (result._tag !== "Success") throw new Error(`fresh write failed: ${String(result.failure)}`);
  ctx.model.last = { id: ctx.id, req, view: withoutFeedback(result.success) };
  ctx.model.versions.set(ctx.id, [...(ctx.model.versions.get(ctx.id) ?? []), result.success.baseVersion]);
};

/** A write with `baseVersion` and `key` must fail with a 409 and leave the board untouched. */
const expectConflict = async (ctx: SeqStep, baseVersion: string | null, key: string) => {
  const req = { kind: "md", content: `other${ctx.step}`, baseVersion, idempotencyKey: key };
  const result = await ctx.b.attempt(writeCard(ctx.id, req as Parameters<typeof writeCard>[1], agentCaller));
  expect(result._tag === "Failure" && result.failure, `${key} must conflict`).toBeInstanceOf(ConflictError);
};

const staleWrite = async (ctx: SeqStep) => {
  const current = await currentCard(ctx);
  const stale = (ctx.model.versions.get(ctx.id) ?? []).find((v) => v !== current?.baseVersion);
  if (stale !== undefined) await expectConflict(ctx, stale, `s${ctx.step}`);
};

const createOverExisting = async (ctx: SeqStep) => {
  if ((await currentCard(ctx)) !== null) await expectConflict(ctx, null, `c${ctx.step}`);
};

const reusedKey = async (ctx: SeqStep) => {
  const last = ctx.model.last;
  if (last !== null) await expectConflict(ctx, (await currentCard(ctx))?.baseVersion ?? null, last.req.idempotencyKey);
};

const replay = async ({ b, model }: SeqStep) => {
  if (model.last === null) return;
  const result = await b.attempt(writeCard(model.last.id, model.last.req, agentCaller));
  expect(result._tag === "Success" && withoutFeedback(result.success)).toEqual(model.last.view);
};

const revert = async ({ b, id, step }: SeqStep) => {
  const history = await b.attempt(getCardHistory(id, {}));
  const target = history._tag === "Success" ? history.success?.at(-1) : undefined;
  if (target !== undefined) {
    await b.attempt(revertCard({ cardId: id, targetSha: target.sha, idempotencyKey: `r${step}` }, agentCaller));
  }
};

const restore = async ({ b }: SeqStep) => {
  const head = (await b.snapshot()).head;
  if (head !== null) await b.attempt(restoreBoard({ targetSha: head }, humanCaller));
};

const newMark =
  (caller: Caller) =>
  async ({ b, model, step }: SeqStep) => {
    const made = await b.attempt(createMark({ text: `n${step}`, anchor: { x: step, y: 0 } }, caller));
    if (made._tag === "Success") model.marks.push(made.success.id);
  };

const SEQ_HANDLERS: Record<SeqOp["op"], (ctx: SeqStep) => Promise<void>> = {
  write: freshWrite,
  stale: staleWrite,
  create: createOverExisting,
  reuse: reusedKey,
  replay,
  revert,
  restore,
  place: async ({ b, id, step }) => void (await b.attempt(placeCard(id, { x: step }, humanCaller))),
  note: newMark(agentCaller),
  mark: newMark(humanCaller),
  submit: async ({ b }) => void (await b.attempt(submitFeedback({}, humanCaller))),
  ack: async (ctx) => {
    const mark = pickOf(ctx.model.marks, ctx.step);
    if (mark !== undefined) await ctx.b.attempt(ackMark(mark, { status: "seen" }, agentCaller));
  },
  resolve: async (ctx) => {
    const mark = pickOf(ctx.model.marks, ctx.step);
    if (mark !== undefined) await ctx.b.attempt(resolveMark(mark, humanCaller));
  },
  edit: async (ctx) => {
    const mark = pickOf(ctx.model.marks, ctx.step);
    if (mark !== undefined) await ctx.b.attempt(updateMark(mark, { text: `e${ctx.step}` }, humanCaller));
  },
};

describe("invariant: seq is monotonic and baseVersion + Idempotency-Key guard every write", () => {
  it("never rewinds seq, logs events in strictly increasing seq, replays exactly, and rejects stale writes", async () => {
    await forAll("seq-occ", array(seqOp, 16), async (ops) => {
      const bus = makeFakeEventBus();
      const b = board(bus.layer, ["a", "b"]);
      const model: SeqModel = { last: null, versions: new Map(), marks: [] };
      let seq = (await b.snapshot()).seq;
      for (const [step, op] of ops.entries()) {
        const logged = bus.log.length;
        await SEQ_HANDLERS[op.op]({ b, model, id: cid(op.id), step });
        const after = (await b.snapshot()).seq;
        expect(after).toBeGreaterThanOrEqual(seq);
        const fresh = bus.log.slice(logged);
        if (fresh.length > 0) expect(fresh.at(-1)?.seq).toBe(after);
        if (after === seq) expect(fresh).toEqual([]);
        seq = after;
      }
      const seqs = bus.log.map((e) => e.seq);
      expect(seqs).toEqual([...new Set(seqs)].toSorted((x, y) => x - y));
    });
  });
});

// ── Review batch gate + agent-loop safety ───────────────────────────────────

const REVIEW_KINDS = [
  "mark",
  "note",
  "noteEdit",
  "noteResolve",
  "edit",
  "resolve",
  "ack",
  "submit",
  "submitIds",
  "submitMsg",
  "write",
  "otherWrite",
] as const;

interface ReviewOp {
  readonly op: (typeof REVIEW_KINDS)[number];
  readonly pick: number;
}

const reviewOp: Arb<ReviewOp> = arb((rng) => ({ op: oneOf(REVIEW_KINDS).gen(rng), pick: rng.int(0, 7) }));

interface ReviewModel {
  readonly human: MarkId[];
  readonly notes: MarkId[];
  /** Agent-delivered feedback ids, per agent instance. */
  readonly delivered: Map<string, string[]>;
}

interface ReviewStep {
  readonly b: ReturnType<typeof board>;
  readonly log: ReadonlyArray<DeskEvent>;
  readonly model: ReviewModel;
  readonly pick: number;
  readonly step: number;
}

const drain =
  (caller: Caller) =>
  async ({ b, model, step }: ReviewStep) => {
    const req = { kind: "md", content: "x", baseVersion: null, idempotencyKey: `w${step}` } as const;
    const res = await b.attempt(writeCard(cid(`w${step}`), req, caller));
    const items = res._tag === "Success" ? (res.success.userFeedback ?? []) : [];
    for (const item of items) expect(item.authorKind, `agent note ${item.id} leaked into userFeedback[]`).toBe("human");
    model.delivered.set(caller.instance, [...(model.delivered.get(caller.instance) ?? []), ...items.map((m) => m.id)]);
  };

const submitTwice = async ({ b, log }: ReviewStep) => {
  await b.attempt(submitFeedback({}, humanCaller));
  const before = log.length;
  const again = await b.attempt(submitFeedback({}, humanCaller));
  expect(again._tag === "Success" && again.success.count, "re-submit without new marks").toBe(0);
  expect(log.length, "re-submit without new marks published an event").toBe(before);
};

const draft =
  (caller: Caller, into: "human" | "notes") =>
  async ({ b, model, step }: ReviewStep) => {
    const made = await b.attempt(createMark({ text: `t${step} 草稿 🖍️`, anchor: { x: step, y: 0 } }, caller));
    if (made._tag === "Success") model[into].push(made.success.id);
  };

/** Runs `act` on the human mark or agent note the op picks, when one exists. */
const onPicked =
  (
    from: "human" | "notes",
    act: (id: MarkId, step: number) => Effect.Effect<unknown, unknown, BoardStore | EventBus | CaptureService>,
  ) =>
  async ({ b, model, pick, step }: ReviewStep) => {
    const id = pickOf(model[from], pick);
    if (id !== undefined) await b.attempt(act(id, step));
  };

const REVIEW_HANDLERS: Record<ReviewOp["op"], (ctx: ReviewStep) => Promise<void>> = {
  mark: draft(humanCaller, "human"),
  note: draft(agentCaller, "notes"),
  noteEdit: onPicked("notes", (id, step) => updateMark(id, { text: `edit${step}` }, agentCaller)),
  noteResolve: onPicked("notes", (id) => resolveMark(id, agentCaller)),
  edit: onPicked("human", (id, step) => updateMark(id, { text: `edit${step}` }, humanCaller)),
  resolve: onPicked("human", (id) => resolveMark(id, humanCaller)),
  ack: onPicked("human", (id) => ackMark(id, { status: "working" }, agentCaller)),
  submit: submitTwice,
  submitIds: async ({ b, model, pick }) => {
    const ids = [pickOf(model.human, pick), pickOf(model.notes, pick)].filter((id) => id !== undefined);
    if (ids.length > 0) await b.attempt(submitFeedback({ markIds: [...ids, ...ids] }, humanCaller));
  },
  submitMsg: async ({ b, step }) =>
    void (await b.attempt(submitFeedback({ message: step % 2 === 0 ? "  " : `ship it 🚢 ${step}` }, humanCaller))),
  write: drain(agentCaller),
  otherWrite: drain(otherAgent),
};

/** A review batch is human, non-empty, duplicate-free, and never carries an agent note. */
const checkBatch = (event: DeskEvent, notes: ReadonlySet<string>): void => {
  const ids = event.markIds ?? [];
  expect(event.authorKind).toBe("human");
  expect(ids.length > 0 || event.message !== undefined, "empty review.submitted").toBe(true);
  expect(new Set(ids).size, "duplicate mark in one review.submitted").toBe(ids.length);
  expect(
    ids.filter((id) => notes.has(id)),
    "agent notes submitted",
  ).toEqual([]);
};

const assertReviewEvents = (log: ReadonlyArray<DeskEvent>, notes: ReadonlySet<string>): void => {
  for (const event of log) {
    if (event.type.startsWith("mark.")) expect(isChannelEvent(event), `${event.type} woke a channel`).toBe(false);
    if (event.type === "review.submitted") checkBatch(event, notes);
  }
};

describe("invariant: the review batch gate never lets agent notes or raw drafts wake an agent", () => {
  it("keeps notes out of userFeedback[], review batches, channels, polls, and webhooks", async () => {
    await forAll(
      "review-gate",
      array(reviewOp, 18),
      async (ops) => {
        const scope = Effect.runSync(Scope.make());
        const recorder = recordingFetch();
        const shape: EventBusShape = Effect.runSync(
          makeEventBus({ fetchImpl: recorder.fetchImpl }).pipe(Scope.provide(scope)),
        );
        const events = ["mark.created", "mark.updated", "mark.resolved", "review.submitted"] as const;
        await Effect.runPromise(
          shape.registerWebhook(webhookReg("http://100.101.1.2:9/hook", { events: [...events] }), humanCaller.instance),
        );
        const log: DeskEvent[] = [];
        const tapped: EventBusShape = {
          ...shape,
          publish: (event) =>
            Effect.andThen(
              Effect.sync(() => log.push(event)),
              shape.publish(event),
            ),
        };
        const b = board(Layer.succeed(EventBus, tapped), ["a"]);
        const model: ReviewModel = { human: [], notes: [], delivered: new Map() };
        for (const [step, op] of ops.entries()) await REVIEW_HANDLERS[op.op]({ b, log, model, pick: op.pick, step });
        const notes = new Set<string>(model.notes);
        assertReviewEvents(log, notes);
        const agentMark = (event: DeskEvent) => event.authorKind === "agent" && event.type.startsWith("mark.");
        const hooked = (event: DeskEvent) =>
          (events as ReadonlyArray<string | null>).includes(webhookEventOf(event.type));
        const expected = log.filter((event) => hooked(event) && !agentMark(event));
        const delivered = await recorder.count(expected.length);
        await new Promise((wake) => setImmediate(wake));
        expect(delivered.map((d) => (JSON.parse(d.body) as DeskEvent).seq).toSorted((x, y) => x - y)).toEqual(
          expected.map((e) => e.seq),
        );
        for (const ids of model.delivered.values()) for (const id of ids) expect(notes.has(id)).toBe(false);
        await Effect.runPromise(Scope.close(scope, Exit.void));
      },
      { runs: 120 },
    );
  });
});

// ── AssetStore LRU budget ───────────────────────────────────────────────────

type AssetOp =
  | { readonly op: "upload"; readonly size: number; readonly salt: number }
  | { readonly op: "read"; readonly pick: number }
  | { readonly op: "unref"; readonly pick: number }
  | {
      readonly op: "ref";
      readonly pick: number;
      readonly board: number;
      readonly spelling: "plain" | "json" | "upper";
    };

const assetOp: Arb<AssetOp> = arb<AssetOp>((rng) => {
  const kind = oneOf(["upload", "upload", "read", "ref", "unref"] as const).gen(rng);
  if (kind === "upload") return { op: kind, size: rng.int(1, 45), salt: rng.int(0, 6) };
  if (kind === "ref") {
    const spelling = oneOf(["plain", "json", "upper"] as const).gen(rng);
    return { op: kind, pick: rng.int(0, 9), board: rng.int(0, 2), spelling };
  }
  return { op: kind, pick: rng.int(0, 9) };
});

const BUDGET = 100;

const spell = (url: string, spelling: "plain" | "json" | "upper"): string => {
  if (spelling === "json") return JSON.stringify({ assetUrl: url }).replaceAll("/", "\\/");
  return spelling === "upper" ? `<img src="${url.toUpperCase().replace("/A/", "/a/")}">` : `![x](${url})`;
};

interface AssetWorld {
  readonly store: ReturnType<typeof makeFakeAssetStore>;
  /** Card bodies across boards, keyed `board:step`. */
  readonly cards: Map<string, string>;
  readonly uploaded: string[];
  readonly policy: AssetPolicy;
}

interface StoredFile {
  readonly n: string;
  readonly size: number;
  readonly at: number;
}

/** Names a card body still points at, by any spelling the server must honor. */
const referencedNow = ({ store, cards, uploaded }: AssetWorld): ReadonlySet<string> => {
  const bodies = [...cards.values()].map((c) => c.toLowerCase().replaceAll("\\/", "/"));
  return new Set(uploaded.filter((n) => store.files.has(n) && bodies.some((c) => c.includes(`/a/${n}`))));
};

const sizeOf = (files: ReadonlyArray<StoredFile>): number => files.reduce((sum, f) => sum + f.size, 0);

/** Evicted files are the least recently used unreferenced ones, and no more of them than the upload needed. */
const checkEvictions = (
  before: ReadonlyArray<StoredFile>,
  world: AssetWorld,
  referenced: ReadonlySet<string>,
  size: number,
) => {
  const byAge = (x: StoredFile, y: StoredFile) => x.at - y.at;
  const evicted = before.filter((f) => !world.store.files.has(f.n)).toSorted(byAge);
  const lru = before.filter((f) => !referenced.has(f.n)).toSorted(byAge);
  expect(sizeOf([...world.store.files].map(([n, f]) => ({ n, size: f.size, at: 0 })))).toBeLessThanOrEqual(BUDGET);
  expect(evicted.map((f) => f.n)).toEqual(lru.slice(0, evicted.length).map((f) => f.n));
  const keptOneMore = sizeOf(before) - sizeOf(evicted.slice(0, -1)) + size;
  expect(evicted.length === 0 || keptOneMore > BUDGET, "evicted more than needed").toBe(true);
};

const upload = async (world: AssetWorld, op: { readonly size: number; readonly salt: number }) => {
  const referenced = referencedNow(world);
  const before = [...world.store.files].map(([n, f]) => ({ n, size: f.size, at: f.accessedMs }));
  const bytes = new Uint8Array(op.size).fill(op.salt + 1);
  const result = await Effect.runPromise(
    Effect.result(uploadAsset({ contentType: "image/png", bytes }, humanCaller, world.policy)),
  );
  for (const n of referenced) expect(world.store.files.has(n), `referenced ${n} evicted`).toBe(true);
  if (result._tag === "Failure") {
    expect(world.store.files.size, "a refused upload evicted something").toBe(before.length);
    return;
  }
  const name = result.success.url.slice("/a/".length);
  const fresh = !before.some((f) => f.n === name);
  if (!world.uploaded.includes(name)) world.uploaded.push(name);
  if (fresh) checkEvictions(before, world, referenced, op.size);
  else expect(world.store.files.size, "a re-upload evicted something").toBe(before.length);
};

const ASSET_HANDLERS: {
  readonly [K in AssetOp["op"]]: (world: AssetWorld, op: Extract<AssetOp, { op: K }>, step: number) => unknown;
} = {
  upload: (world, op) => upload(world, op),
  read: ({ store, uploaded }, op) => {
    const name = pickOf(uploaded, op.pick);
    if (name !== undefined) Effect.runSync(store.shape.read(name));
  },
  ref: ({ cards, uploaded }, op, step) => {
    const name = pickOf(uploaded, op.pick);
    if (name !== undefined) cards.set(`${op.board}:${step}`, spell(`/a/${name}`, op.spelling));
  },
  unref: ({ cards }, op) => cards.delete(pickOf([...cards.keys()], op.pick) ?? ""),
};

const runAssetOp = <K extends AssetOp["op"]>(world: AssetWorld, op: Extract<AssetOp, { op: K }>, step: number) =>
  (ASSET_HANDLERS[op.op] as (world: AssetWorld, op: AssetOp, step: number) => unknown)(world, op, step);

describe("invariant: the asset budget never evicts a referenced asset and evicts the rest LRU", () => {
  it("holds across uploads, reads, and references from cards on several boards", async () => {
    await forAll("asset-lru", array(assetOp, 20), async (ops) => {
      const store = makeFakeAssetStore();
      const cards = new Map<string, string>();
      const policy: AssetPolicy = {
        store: store.shape,
        budgetBytes: BUDGET,
        cardContents: () => Effect.succeed([...cards.values()]),
      };
      const world: AssetWorld = { store, cards, uploaded: [], policy };
      for (const [step, op] of ops.entries()) await runAssetOp(world, op, step);
    });
  });
});

// ── Webhook SSRF + host allowlist ───────────────────────────────────────────

const HOSTS = [
  "127.0.0.1",
  "2130706433",
  "0x7f.1",
  "localhost",
  "LOCALHOST",
  "localhost.",
  "[::1]",
  "[0:0:0:0:0:0:0:1]",
  "100.64.0.1",
  "100.127.255.254",
  "100.128.0.1",
  "100.63.255.255",
  "[fd7a:115c:a1e0::1]",
  "[FD7A:115C:A1E0::9]",
  "box.tail1.ts.net",
  "BOX.TAIL1.TS.NET",
  "box.tail1.ts.net.",
  "ts.net",
  "evil-ts.net",
  "169.254.169.254",
  "[::ffff:169.254.169.254]",
  "[::ffff:a9fe:a9fe]",
  "[::ffff:127.0.0.1]",
  "[fe80::1]",
  "10.0.0.1",
  "192.168.1.1",
  "172.16.0.1",
  "0.0.0.0",
  "0",
  "[::]",
  "169.254.169.254.nip.io",
  "metadata.google.internal",
  "hooks.example.com",
  "HOOKS.Example.COM",
  "hooks.example.com.",
  "evil.example.com",
  "hooks.example.com.evil.io",
] as const;

const urlParts = pair(
  pair(oneOf(["http:", "https:", "ftp:", "file:", "javascript:", "HTTPS:"] as const), oneOf(HOSTS)),
  pair(
    oneOf(["", "user@", "127.0.0.1@", "u:p@", "hooks.example.com@"] as const),
    oneOf(["", ":1", ":443", ":65535", ":8080"] as const),
  ),
);

const ALLOWLIST: ReadonlySet<string> = decodeDeskEnv(
  { DESK_WEBHOOK_ALLOWED_HOSTS: " HOOKS.example.com , ,169.254.169.254,[::1] " },
  "/tmp",
).webhookAllowedHosts;

/** Independent spec: the destination fetch would dial, by WHATWG URL rules. */
const safeDestination = (url: URL): boolean => {
  const host = url.hostname;
  if (host.startsWith("[fd7a:115c:a1e0:") || host.endsWith(".ts.net")) return true;
  const v4 = /^100\.(\d+)\.\d+\.\d+$/.exec(host);
  if (v4 !== null) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127;
  return url.protocol === "https:" && host === "hooks.example.com";
};

describe("invariant: webhook destinations stay tailnet or allowlisted HTTPS names (loopback blocked by default)", () => {
  it("parses the allowlist case- and space-insensitively", () => {
    expect([...ALLOWLIST]).toEqual(["hooks.example.com", "169.254.169.254", "[::1]"]);
  });

  it("never admits link-local, private, mapped, non-http, or spoofed hosts", async () => {
    await forAll(
      "ssrf",
      urlParts,
      ([[scheme, host], [userinfo, port]]) => {
        const raw = `${scheme}//${userinfo}${host}${port}/hook`;
        const allowed = isAllowedWebhookUrl(raw, ALLOWLIST);
        const url = URL.parse(raw);
        expect(allowed, raw).toBe(url !== null && ["http:", "https:"].includes(url.protocol) && safeDestination(url));
        expect(
          isAllowedWebhookUrl(`${scheme}//${host}${port}/hook`, ALLOWLIST),
          `userinfo changed the verdict for ${raw}`,
        ).toBe(allowed);
        expect(
          isAllowedWebhookUrl(`${scheme}//${userinfo}${host}/hook`, ALLOWLIST),
          `port changed the verdict for ${raw}`,
        ).toBe(allowed);
      },
      { runs: 200 },
    );
  });
});

// ── UTF-8 chunk splitting: SSE client, channel stream, stdio JSON-RPC ───────

const TEXT_PIECES = ["a", "é", "ß", "€", "草", "稿", "🖍️", "🚢", "👩‍💻", "\\", '"', " ", " ", "𝄞"] as const;
const unicodeText = arb((rng) => Array.from({ length: rng.int(0, 12) }, () => oneOf(TEXT_PIECES).gen(rng)).join(""));

/** Splits `bytes` at random offsets, including mid-character and 1-byte chunks. */
const chunked = (bytes: Uint8Array, cuts: ReadonlyArray<number>): Uint8Array[] => {
  const points = [...new Set(cuts.map((c) => c % (bytes.length + 1)))].toSorted((x, y) => x - y);
  return [0, ...points].map((start, i) => bytes.slice(start, points[i] ?? bytes.length)).filter((c) => c.length > 0);
};

const streamOf = (chunks: ReadonlyArray<Uint8Array>): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

const reviewEvent = (seq: number, message: string): DeskEvent => ({
  seq,
  type: "review.submitted",
  instance: humanCaller.instance,
  authorKind: "human",
  at: "2026-01-15T10:00:00.000Z",
  cardId: null,
  markId: null,
  markIds: [],
  message,
});

const sseFrame = (event: DeskEvent): string =>
  `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
const sseCase = pair(array(unicodeText, 5), array(int(0, 4000), 40));

describe("invariant: UTF-8 frames survive any byte-boundary split", () => {
  it("reassembles SSE events in the HTTP client", async () => {
    await forAll("sse-client", sseCase, async ([messages, cuts]) => {
      const events = messages.map((m, i) => reviewEvent(i + 1, m));
      const bytes = new TextEncoder().encode(`: hello\n\n${events.map(sseFrame).join("")}`);
      const client = httpBoardClient({
        url: "http://draugh.test",
        token: null,
        board: null,
        fetchImpl: async () => new Response(streamOf(chunked(bytes, cuts))),
      });
      const seen: DeskEvent[] = [];
      for await (const event of client.events(0, new AbortController().signal)) seen.push(event);
      expect(seen).toEqual(events);
    });
  });

  it("reassembles the signal that wakes the Claude Code channel, which emits one notice per review", async () => {
    await forAll(
      "sse-channel",
      sseCase,
      async ([messages, cuts]) => {
        const events = messages.map((m, i) => reviewEvent(i + 1, m));
        const signal: DeskEvent = { ...reviewEvent(0, "é"), type: "workspace.updated", marksOnly: true };
        const bytes = new TextEncoder().encode([...events, signal].map(sseFrame).join(""));
        const abort = new AbortController();
        const output = new PassThrough();
        let text = "";
        output.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
        });
        // The channel polls at startup and once its stream opens. Only the signal brings the third poll.
        let polls = 0;
        let sendSignal = (): void => undefined;
        const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
          if (String(input).endsWith("/mcp")) {
            polls += 1;
            if (polls === 2) sendSignal();
            const data = polls === 3 ? events : [];
            return Response.json({ result: { events: data.map((e) => ({ data: e })), cursor: "0", hasMore: false } });
          }
          const chunks = chunked(bytes, cuts);
          return new Response(
            new ReadableStream({
              start(controller) {
                sendSignal = () => {
                  for (const chunk of chunks) controller.enqueue(chunk);
                };
                abort.signal.addEventListener("abort", () => controller.close());
              },
            }),
          );
        };
        const running = runChannel({
          baseUrl: "http://draugh.test",
          token: null,
          boardId: bid("main"),
          since: 0,
          fetchImpl,
          input: new PassThrough(),
          output,
          signal: abort.signal,
          boardRefreshMs: 3_600_000,
        });
        while (polls < 3 || text.split("\n").length <= events.length) await new Promise((wake) => setImmediate(wake));
        abort.abort();
        await running;
        const notices =
          text.trim() === ""
            ? []
            : text
                .trim()
                .split("\n")
                .map((line) => (JSON.parse(line) as { params: unknown }).params);
        expect(notices).toEqual(events.map((event) => channelNotice({ event, boardId: bid("main"), marks: [] })));
      },
      { runs: 100 },
    );
  });

  it("reassembles newline-delimited JSON-RPC lines on stdio", async () => {
    await forAll("stdio-lines", sseCase, async ([messages, cuts]) => {
      const lines = messages.map((m, i) => JSON.stringify({ jsonrpc: "2.0", id: i, method: "echo", params: { m } }));
      const input = new PassThrough();
      const output = new PassThrough();
      const got: string[] = [];
      serveLines(input, output, async (line) => {
        got.push(line);
        return null;
      });
      for (const chunk of chunked(new TextEncoder().encode(lines.map((l) => `${l}\n`).join("")), cuts))
        input.write(chunk);
      await new Promise((wake) => setImmediate(wake));
      expect(got).toEqual(lines);
    });
  });
});
