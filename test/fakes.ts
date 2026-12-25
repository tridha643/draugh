import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { Effect, Layer, PubSub, Schema, Scope as EffectScope, Stream } from "effect";
import {
  registrationOf,
  type Caller,
  type CaptureStatus,
  type CardRevision,
  type DeskEvent,
  type WebhookRecord,
  type WebhookRegistration,
} from "../src/domain/api.ts";
import { CardId, InstanceId, MarkId, baseVersionOf } from "../src/domain/board-ids.ts";
import { SCOPES, type CardRecord, type Frame, type Palette, type Scope } from "../src/domain/board.ts";
import { resolveCardKits, resolveCardMeta, resolveCardTitle, resolveComponent } from "../src/domain/card-meta.ts";
import { replaceIncomingEdges, toggledEdges, validateTreeEdgeAdditions, type Edge } from "../src/domain/card-edges.ts";
import type { AgentPrimitive, CanvasFrame, CanvasShape } from "../src/domain/canvas-shapes.ts";
import type { MarkRecord } from "../src/domain/mark-record.ts";
import { isTailnetOrLoopbackIp } from "../src/domain/env.ts";
import { revisedBaseVersion } from "../src/adapters/kyber/card-version.ts";
import { directGrant } from "../src/adapters/auth/grant.ts";
import { grantScopes } from "../src/domain/permissions.ts";
import { isOAuthDelivery, MAX_PENDING_ENROLLMENTS } from "../src/adapters/auth/enrollment.ts";
import { detachRemovedTargets } from "../src/domain/mark-targets.ts";
import type { Scene } from "../src/domain/placement.ts";
import { resolveFrame } from "../src/domain/sizing.ts";
import { AUTOFIT_HYSTERESIS_PX, clampAutoHeight } from "../src/domain/card-sizing.ts";
import type { Reservation } from "../src/domain/reservations.ts";
import type { TraceStep } from "../src/domain/trace.ts";
import { AssetStore, type AssetStoreShape } from "../src/ports/assets.ts";
import {
  AuthStore,
  type AgentGrant,
  type Approval,
  type AuthStoreShape,
  type EnrollmentStatus,
  type EnrollmentTicket,
} from "../src/ports/auth.ts";
import { CaptureService, type CaptureServiceShape } from "../src/ports/capture.ts";
import {
  BadRequestError,
  type PayloadTooLargeError,
  ConflictError,
  NotFoundError,
  UnavailableError,
} from "../src/ports/errors.ts";
import { layoutConflict, placedFrame } from "../src/ports/layout.ts";
import { resolveSubmittedMarks } from "../src/ports/review.ts";
import { EventBus, type EventBusShape } from "../src/ports/events.ts";
import {
  BoardStore,
  type CommitCardInput,
  type BoardStoreShape,
  type EdgeUpdate,
  type MutationEvent,
  type Submission,
} from "../src/ports/board-store.ts";
import { WorkspaceStore, type BoardPorts, type WorkspaceStoreShape } from "../src/ports/workspace.ts";
import {
  BoardId,
  ProjectId,
  seedRegistry,
  type WorkspaceHandlers,
  type WorkspaceRegistry,
} from "../src/domain/workspace.ts";
import type { DeskPorts } from "../src/control/handlers.ts";
import { makeWorkspaceHandlers } from "../src/control/workspace.ts";
import type { BoardEventTap } from "../src/control/workspace-signals.ts";

export const FIXED_NOW = "2026-01-15T10:00:00.000Z";

export const cid = (raw: string): CardId => Schema.decodeSync(CardId)(raw);
export const mid = (raw: string): MarkId => Schema.decodeSync(MarkId)(raw);
export const iid = (raw: string): InstanceId => Schema.decodeSync(InstanceId)(raw);
export const bid = (raw: string): BoardId => Schema.decodeSync(BoardId)(raw);
export const pid = (raw: string): ProjectId => Schema.decodeSync(ProjectId)(raw);

export const humanCaller: Caller = { kind: "human", instance: iid("tri@mac"), scopes: new Set(SCOPES) };
export const agentCaller: Caller = {
  kind: "agent",
  instance: iid("codex@vps-1"),
  scopes: new Set(["read", "write", "edit"]),
};

export const DEFAULT_FRAME: Frame = { x: 0, y: 0, w: 640, h: 480, zIndex: 0 };

export const makeCard = (id: string, overrides: Partial<Omit<CardRecord, "id">> = {}): CardRecord => {
  const content = overrides.content ?? `<main>${id}</main>`;
  return {
    id: cid(id),
    kind: "html",
    title: id,
    content,
    frame: DEFAULT_FRAME,
    baseVersion: baseVersionOf(content),
    rev: 1,
    seq: 1,
    author: agentCaller.instance,
    updatedAt: FIXED_NOW,
    ...overrides,
  };
};

export const makeMark = (id: string, overrides: Partial<Omit<MarkRecord, "id">> = {}): MarkRecord => ({
  id: mid(id),
  seq: 1,
  author: humanCaller.instance,
  status: "open",
  text: "tighten this headline",
  target: { cardId: null, x: 10, y: 20, w: 100, h: 40 },
  anchor: { x: 120, y: 20 },
  strokes: [{ id: "s1", points: [{ x: 10, y: 20, pressure: 0.5 }], size: 4 }],
  shapes: [{ id: "r1", shape: "ellipse", x: 10, y: 20, w: 100, h: 40, seed: 7, hachure: false }],
  replies: [],
  createdAt: FIXED_NOW,
  resolvedAt: null,
  ...overrides,
});

const shaOf = (text: string): string => createHash("sha1").update(text).digest("hex");

interface StoredRevision {
  readonly sha: string;
  readonly card: CardRecord;
  readonly message: string;
}

interface IdempotentResult {
  readonly fingerprint: string;
  readonly cards: ReadonlyArray<CardRecord>;
}

interface GitState {
  seq: number;
  head: string | null;
  palette: Palette;
  markCounter: number;
  edges: ReadonlyArray<Edge>;
  agentPrimitives: ReadonlyArray<AgentPrimitive>;
  canvasShapes: ReadonlyArray<CanvasShape>;
  canvasFrames: ReadonlyArray<CanvasFrame>;
  trace: ReadonlyArray<TraceStep>;
  readonly reservations: Map<string, Reservation>;
  readonly cards: Map<string, CardRecord>;
  readonly revisions: Map<string, StoredRevision[]>;
  readonly marks: Map<string, MarkRecord>;
  readonly idempotency: Map<string, IdempotentResult>;
  readonly submissions: Map<string, { payload: string; receipt: Omit<Submission, "replayed"> }>;
}

interface FakeGitStore {
  readonly layer: Layer.Layer<BoardStore>;
  readonly shape: BoardStoreShape;
}

const commitRevision = (state: GitState, card: CardRecord, message: string): CardRecord => {
  state.cards.set(card.id, card);
  const sha = shaOf(`${card.id}:${card.seq}:${card.baseVersion}`);
  state.revisions.set(card.id, [...(state.revisions.get(card.id) ?? []), { sha, card, message }]);
  state.head = sha;
  return card;
};

const replaceEdgesInto = (state: GitState, id: CardId, edges: ReadonlyArray<Edge> | undefined): void => {
  state.edges = replaceIncomingEdges(state.edges, id, edges);
};

const treeError = (
  base: ReadonlyArray<Edge>,
  added: ReadonlyArray<Pick<Edge, "from" | "to">> = [],
): BadRequestError | null => {
  const violation = validateTreeEdgeAdditions(base, added);
  return violation && new BadRequestError({ message: violation.message, issues: [violation.issue] });
};

const incomingError = (state: GitState, id: CardId, edges: ReadonlyArray<Edge> | undefined): BadRequestError | null =>
  treeError(
    state.edges.filter((e) => e.to !== id),
    edges,
  );

const idempotentCards = <E>(
  state: GitState,
  author: InstanceId,
  key: string,
  fingerprint: string,
  run: () => Effect.Effect<ReadonlyArray<CardRecord>, E>,
): Effect.Effect<ReadonlyArray<CardRecord>, E | ConflictError> => {
  const slot = `${author}\u0000${key}`;
  const prior = state.idempotency.get(slot);
  if (prior === undefined) {
    return run().pipe(Effect.tap((cards) => Effect.sync(() => state.idempotency.set(slot, { fingerprint, cards }))));
  }
  return prior.fingerprint === fingerprint
    ? Effect.succeed(prior.cards)
    : Effect.fail(
        new ConflictError({
          message: "Idempotency-Key reused with a different payload",
          currentBaseVersion: prior.cards[0]?.baseVersion ?? null,
        }),
      );
};

const idempotent = <E>(
  state: GitState,
  author: InstanceId,
  key: string,
  fingerprint: string,
  eventOf: MutationEvent<CardRecord> | undefined,
  run: () => Effect.Effect<CardRecord, E>,
): Effect.Effect<CardRecord, E | ConflictError> => {
  const replayed = state.idempotency.has(`${author}\u0000${key}`);
  const cards = idempotentCards(state, author, key, fingerprint, () => Effect.map(run(), (card) => [card]));
  return Effect.map(cards, ([card]) => {
    if (card === undefined) throw new Error("Expected a replayed card");
    if (replayed) eventOf?.(card, state.seq + 1);
    return card;
  });
};

const cardKitsField = (
  input: Pick<CommitCardInput, "kind" | "kits">,
  current: CardRecord | undefined,
): { readonly kits?: ReadonlyArray<NonNullable<CardRecord["kits"]>[number]> } => {
  const kits = resolveCardKits(input.kind, input.kits, current?.kits);
  return kits === undefined ? {} : { kits };
};

const cardMetaField = (
  input: Pick<CommitCardInput, "kind" | "meta">,
  current: CardRecord | undefined,
): { readonly meta?: NonNullable<CardRecord["meta"]> } => {
  const meta = resolveCardMeta(input.kind, input.meta, current?.meta);
  return meta === undefined ? {} : { meta };
};

const cardComponentField = (input: Pick<CommitCardInput, "kind" | "content">): Pick<CardRecord, "component"> => {
  const component = resolveComponent(input.kind, input.content);
  return component === undefined ? {} : { component };
};

const sceneOf = (state: GitState): Scene => ({
  cards: [...state.cards.values()],
  marks: [...state.marks.values()],
  edges: state.edges,
  canvasShapes: state.canvasShapes,
  canvasFrames: state.canvasFrames,
  agentPrimitives: state.agentPrimitives,
});

const committedFrame = (state: GitState, input: CommitCardInput, current: CardRecord | undefined): Frame =>
  input.frame ??
  current?.frame ??
  input.placement?.(sceneOf(state)) ??
  resolveFrame(input.kind, input.content, undefined);

const commitCardIn = (
  state: GitState,
  input: CommitCardInput,
): Effect.Effect<CardRecord, BadRequestError | ConflictError> => {
  const current = state.cards.get(input.id);
  const currentVersion = current?.baseVersion ?? null;
  if (currentVersion !== input.baseVersion) {
    return Effect.fail(new ConflictError({ message: "stale baseVersion", currentBaseVersion: currentVersion }));
  }
  const broken = incomingError(state, input.id, input.edges);
  if (broken) return Effect.fail(broken);
  state.seq += 1;
  replaceEdgesInto(state, input.id, input.edges);
  const card = {
    id: input.id,
    kind: input.kind,
    title: resolveCardTitle(input.id, input.title, current?.title),
    content: input.content,
    frame: committedFrame(state, input, current),
    baseVersion: baseVersionOf(input.content),
    rev: (current?.rev ?? 0) + 1,
    seq: state.seq,
    author: input.author,
    updatedAt: FIXED_NOW,
    ...cardKitsField(input, current),
    ...cardMetaField(input, current),
    ...cardComponentField(input),
  };
  if (current) card.baseVersion = revisedBaseVersion(current, card, current.content === card.content);
  return Effect.succeed(commitRevision(state, card, input.message));
};

const detaching = <A>(state: GitState, mutate: () => A): A => {
  const before = sceneOf(state);
  const out = mutate();
  for (const mark of detachRemovedTargets(before, sceneOf(state), [...state.marks.values()])) {
    state.marks.set(mark.id, { ...mark, seq: state.seq });
  }
  return out;
};

const toCardRevision = (rev: StoredRevision): CardRevision => ({
  sha: rev.sha,
  rev: rev.card.rev,
  label: `v${rev.card.rev}`,
  baseVersion: rev.card.baseVersion,
  author: rev.card.author,
  message: rev.message,
  at: rev.card.updatedAt,
});

type FakeSnapshot = Effect.Success<ReturnType<BoardStoreShape["snapshot"]>>;

const sameItems = <T>(a: ReadonlyArray<T>, b: ReadonlyArray<T>): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i]);

const sameSnapshot = (a: FakeSnapshot, b: FakeSnapshot): boolean =>
  a.head === b.head &&
  a.seq === b.seq &&
  a.palette === b.palette &&
  sameItems(a.cards, b.cards) &&
  sameItems(a.marks, b.marks) &&
  a.edges === b.edges &&
  a.agentPrimitives === b.agentPrimitives &&
  a.canvasShapes === b.canvasShapes &&
  a.canvasFrames === b.canvasFrames;

const memoSnapshot = (state: GitState): (() => FakeSnapshot) => {
  let last: FakeSnapshot | null = null;
  return () => {
    const next: FakeSnapshot = {
      head: state.head,
      seq: state.seq,
      palette: state.palette,
      cards: [...state.cards.values()],
      marks: [...state.marks.values()],
      edges: state.edges,
      agentPrimitives: state.agentPrimitives,
      canvasShapes: state.canvasShapes,
      canvasFrames: state.canvasFrames,
    };
    if (last !== null && sameSnapshot(last, next)) return last;
    last = next;
    return next;
  };
};

const isRetryOf = (
  request: Pick<MarkRecord, "author" | "idempotencyKey">,
  mark: Pick<MarkRecord, "author" | "idempotencyKey">,
): boolean =>
  request.idempotencyKey !== undefined &&
  request.idempotencyKey === mark.idempotencyKey &&
  request.author === mark.author;

const makeGitShape = (state: GitState, snapshot = memoSnapshot(state)): BoardStoreShape => ({
  snapshot: () => Effect.sync(snapshot),
  getCard: (id) => Effect.sync(() => state.cards.get(id) ?? null),
  commitCard: (input, eventOf) =>
    Effect.suspend(() => {
      const { author, idempotencyKey, placement: _placement, request, ...payload } = input;
      return idempotent(state, author, idempotencyKey, JSON.stringify(request ?? payload), eventOf, () =>
        detaching(state, () => commitCardIn(state, input)),
      );
    }),
  deriveCard: (request, author, build, eventOf) =>
    Effect.suspend(() =>
      idempotent<BadRequestError | ConflictError | NotFoundError | PayloadTooLargeError>(
        state,
        author,
        request.idempotencyKey,
        JSON.stringify(request),
        eventOf,
        () => {
          const source = state.cards.get(request.sourceId);
          if (source === undefined)
            return Effect.fail(new NotFoundError({ message: `card ${request.sourceId} not found` }));
          const input = build(source);
          if (input instanceof Error) return Effect.fail(input);
          return detaching(state, () =>
            commitCardIn(state, { ...input, author, idempotencyKey: request.idempotencyKey }),
          );
        },
      ),
    ),
  deriveCards: (request, author, build, eventOf) =>
    Effect.suspend(() =>
      idempotentCards<BadRequestError | ConflictError | NotFoundError>(
        state,
        author,
        request.idempotencyKey,
        JSON.stringify(request),
        () => {
          const source = state.cards.get(request.sourceId);
          if (source === undefined)
            return Effect.fail(new NotFoundError({ message: `card ${request.sourceId} not found` }));
          const inputs = build(source, sceneOf(state));
          if (inputs instanceof Error) return Effect.fail(inputs);
          return Effect.forEach(inputs, (input) =>
            Effect.tap(commitCardIn(state, { ...input, author, idempotencyKey: request.idempotencyKey }), (card) =>
              Effect.sync(() => eventOf(card, card.seq)),
            ),
          );
        },
      ),
    ),
  placeCard: (id, patch, author) =>
    Effect.suspend<CardRecord | null, BadRequestError | ConflictError, never>(() =>
      detaching(state, () => {
        const current = state.cards.get(id);
        if (current === undefined) return Effect.succeed(null);
        const conflict = layoutConflict(patch.layoutGuard, author, state.seq);
        if (conflict) return Effect.fail(conflict);
        const broken = incomingError(state, id, patch.edges);
        if (broken) return Effect.fail(broken);
        replaceEdgesInto(state, id, patch.edges);
        state.seq += 1;
        const card = { ...current, frame: placedFrame(current.frame, patch), seq: state.seq, author };
        return Effect.succeed(commitRevision(state, card, `place ${id}`));
      }),
    ),
  syncAutoFitHeight: (id, height) =>
    Effect.sync(() => {
      const current = state.cards.get(id);
      if (current === undefined) return null;
      const h = height === undefined ? current.frame.h : clampAutoHeight(current.kind, height);
      if (current.frame.heightMode !== "auto" || Math.abs(h - current.frame.h) < AUTOFIT_HYSTERESIS_PX) {
        return { card: current, changed: false };
      }
      state.seq += 1;
      const card = { ...current, frame: { ...current.frame, h }, seq: state.seq };
      state.cards.set(id, card);
      return { card, changed: true };
    }),
  deleteCard: (id) =>
    Effect.sync(() =>
      detaching(state, () => {
        if (!state.cards.delete(id)) return { deleted: false, seq: state.seq };
        state.revisions.delete(id);
        state.reservations.delete(`card ${id}`);
        state.edges = state.edges.filter((e) => e.from !== id && e.to !== id);
        state.seq += 1;
        return { deleted: true, seq: state.seq };
      }),
    ),
  history: (id, limit) =>
    Effect.sync(() => {
      const revisions = state.revisions.get(id);
      return revisions === undefined ? null : revisions.toReversed().slice(0, limit).map(toCardRevision);
    }),
  contentAt: (id, sha) => Effect.sync(() => state.revisions.get(id)?.find((r) => r.sha === sha)?.card.content ?? null),
  revertCard: (input, eventOf) =>
    Effect.suspend(() => {
      const target = state.revisions.get(input.cardId)?.find((r) => r.sha === input.targetSha);
      const current = state.cards.get(input.cardId);
      if (target === undefined || current === undefined) return Effect.succeed(null);
      const fingerprint = JSON.stringify([input.cardId, input.targetSha]);
      return idempotent(state, input.author, input.idempotencyKey, fingerprint, eventOf, () =>
        commitCardIn(state, {
          ...target.card,
          baseVersion: current.baseVersion,
          frame: current.frame,
          edges: undefined,
          message: `revert ${input.cardId} to ${input.targetSha}`,
          author: input.author,
          idempotencyKey: input.idempotencyKey,
        }),
      );
    }),
  boardHistory: (limit) =>
    Effect.sync(() =>
      [...state.revisions.values()]
        .flat()
        .toSorted((x, y) => y.card.seq - x.card.seq)
        .slice(0, limit)
        .map((rev) => ({
          sha: rev.sha,
          shortSha: rev.sha.slice(0, 7),
          message: rev.message,
          author: rev.card.author,
          at: rev.card.updatedAt,
          isHead: rev.sha === state.head,
          card: rev.card.id,
        })),
    ),
  restoreBoard: (targetSha) =>
    Effect.sync(() => {
      const known = [...state.revisions.values()].flat().some((rev) => rev.sha === targetSha);
      if (!known) return null;
      state.seq += 1;
      state.head = shaOf(`restore:${targetSha}:${state.seq}`);
      return { sha: state.head, seq: state.seq, restoredFrom: targetSha };
    }),
  createMark: (mark) =>
    Effect.sync(() => {
      const prior = [...state.marks.values()].find((m) => isRetryOf(mark, m));
      if (prior) return { mark: prior, replayed: true };
      state.markCounter += 1;
      state.seq += 1;
      const saved: MarkRecord = { ...mark, id: mid(`m${state.markCounter}`), seq: state.seq };
      state.marks.set(saved.id, saved);
      return { mark: saved, replayed: false };
    }),
  seedMark: (mark) =>
    Effect.sync(() => {
      state.seq += 1;
      const saved: MarkRecord = { ...mark, seq: state.seq };
      state.marks.set(saved.id, saved);
      return saved;
    }),
  updateMark: (id, change) =>
    Effect.sync(() => {
      const latest = state.marks.get(id);
      if (latest === undefined) return null;
      const next = change(latest);
      if (next === latest) return { mark: latest, changed: false };
      state.seq += 1;
      const mark: MarkRecord = { ...next, seq: state.seq };
      state.marks.set(id, mark);
      return { mark, changed: true };
    }),
  submitMarks: (picked, submittedAt, author, request) =>
    Effect.gen(function* () {
      const slot = JSON.stringify([author, request.idempotencyKey]);
      const payload = JSON.stringify([request.markIds, request.message]);
      const prior = state.submissions.get(slot);
      if (prior) {
        if (prior.payload !== payload)
          return yield* new ConflictError({
            message: "Idempotency-Key reused with a different payload",
            currentBaseVersion: null,
          });
        return { ...prior.receipt, replayed: true };
      }
      const current = picked.flatMap((id) => state.marks.get(id) ?? []);
      const marks = resolveSubmittedMarks(current, request.markIds);
      if (!Array.isArray(marks)) return yield* marks;
      const markIds = marks.map((mark) => mark.id);
      if (!marks.length && !request.message?.trim()) return { seq: state.seq, submittedAt, markIds, replayed: true };
      state.seq += 1;
      for (const mark of marks) state.marks.set(mark.id, { ...mark, submittedAt });
      const receipt = { seq: state.seq, submittedAt, markIds };
      if (request.idempotencyKey !== undefined) state.submissions.set(slot, { payload, receipt });
      return { ...receipt, marks, replayed: false };
    }),
  readMarks: () => Effect.sync(() => [...state.marks.values()]),
  getMark: (id) => Effect.sync(() => state.marks.get(id) ?? null),
  nextMarkId: () =>
    Effect.sync(() => {
      state.markCounter += 1;
      return mid(`m${state.markCounter}`);
    }),
  setPalette: (palette) =>
    Effect.sync(() => {
      state.seq += 1;
      state.palette = palette;
      return state.seq;
    }),
  setEdge: (edge, connect) =>
    Effect.suspend<EdgeUpdate, BadRequestError | NotFoundError, never>(() =>
      detaching(state, () => {
        const missing = [edge.from, edge.to].find((id) => !state.cards.has(id));
        if (missing) return Effect.fail(new NotFoundError({ message: `card ${missing} not found` }));
        const broken = connect && treeError(state.edges, [edge]);
        if (broken) return Effect.fail(broken);
        const edges = toggledEdges(state.edges, edge, connect);
        if (edges !== null) {
          state.seq += 1;
          state.edges = edges;
        }
        return Effect.succeed({ edges: state.edges, seq: state.seq, changed: edges !== null });
      }),
    ),
  updateCanvas: (change) =>
    Effect.map(change(snapshot(), state.seq), (edit) =>
      detaching(state, () => {
        state.seq += 1;
        const { canvasShapes, canvasFrames, agentPrimitives } = { ...state, ...edit };
        Object.assign(state, { canvasShapes, canvasFrames, agentPrimitives });
        return { ...edit, seq: state.seq };
      }),
    ),
  setHumanCanvas: (ink, frames) =>
    Effect.sync(() =>
      detaching(state, () => {
        state.seq += 1;
        state.canvasShapes = ink;
        state.canvasFrames = frames;
        return state.seq;
      }),
    ),
  readTrace: () => Effect.sync(() => state.trace),
  updateTrace: (update) =>
    Effect.sync(() => {
      state.trace = update(state.trace);
      return state.trace;
    }),
  readReservations: (now) =>
    Effect.sync(() => [...state.reservations.values()].filter(({ expiresAt }) => expiresAt > now)),
  changeReservation: (target, change) =>
    Effect.suspend(() => {
      const key = `${target.kind} ${target.id}`;
      const isOnBoard =
        target.kind === "card" ? state.cards.has(target.id) : state.canvasFrames.some(({ id }) => id === target.id);
      const next = change(state.reservations.get(key) ?? null, isOnBoard);
      if (next instanceof Error) return Effect.fail(next);
      if (next === null) state.reservations.delete(key);
      else state.reservations.set(key, { target, ...next });
      return Effect.succeed(next);
    }),
});

export const makeFakeBoardStore = (
  seed: {
    readonly cards?: ReadonlyArray<CardRecord>;
    readonly marks?: ReadonlyArray<MarkRecord>;
    readonly edges?: ReadonlyArray<Edge>;
    readonly canvasShapes?: ReadonlyArray<CanvasShape>;
    readonly canvasFrames?: ReadonlyArray<CanvasFrame>;
    readonly agentPrimitives?: ReadonlyArray<AgentPrimitive>;
    readonly palette?: Palette;
    readonly trace?: ReadonlyArray<TraceStep>;
  } = {},
): FakeGitStore => {
  const cards = seed.cards ?? [];
  const marks = seed.marks ?? [];
  const state: GitState = {
    seq: Math.max(0, ...cards.map((c) => c.seq), ...marks.map((m) => m.seq)),
    head: null,
    palette: seed.palette ?? "night",
    markCounter: marks.length,
    edges: seed.edges ?? [],
    agentPrimitives: seed.agentPrimitives ?? [],
    canvasShapes: seed.canvasShapes ?? [],
    canvasFrames: seed.canvasFrames ?? [],
    trace: seed.trace ?? [],
    reservations: new Map(),
    cards: new Map(),
    revisions: new Map(),
    marks: new Map(marks.map((m) => [m.id, m])),
    idempotency: new Map(),
    submissions: new Map(),
  };
  for (const card of cards) commitRevision(state, card, `seed ${card.id}`);
  const shape = makeGitShape(state);
  return { layer: Layer.succeed(BoardStore, shape), shape };
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const fakePng = (label: string): Uint8Array =>
  Uint8Array.from([...PNG_SIGNATURE, ...new TextEncoder().encode(label)]);

interface FakeCapture {
  readonly cardSizes: string[];
  readonly layer: Layer.Layer<CaptureService>;
  readonly shape: CaptureServiceShape;
  readonly renders: string[];
  status: CaptureStatus;
}

export const makeFakeCapture = (initial: CaptureStatus = "ready"): FakeCapture => {
  const renders: string[] = [];
  const cardSizes: string[] = [];
  const state = { status: initial };
  const render = (label: string): Effect.Effect<Uint8Array, UnavailableError> =>
    Effect.suspend(() => {
      if (state.status === "offline") {
        return Effect.fail(new UnavailableError({ message: "capture pool offline", retryAfterSeconds: 5 }));
      }
      renders.push(label);
      return Effect.succeed(fakePng(label));
    });
  const shape: CaptureServiceShape = {
    status: () => Effect.sync(() => state.status),
    renderCard: (card, palette, scale) => {
      cardSizes.push(`${card.frame.w}x${card.frame.h}`);
      return render(`card:${card.id}:${palette}${scale ? `@${scale}` : ""}`);
    },
    inspectLayout: (card, palette, options) =>
      render(`layout:${card.id}:${palette}`).pipe(
        Effect.map((png) => {
          const viewport = { width: options.width ?? card.frame.w, height: card.frame.h };
          const rect = { x: 0, y: 0, w: viewport.width, h: viewport.height };
          const report = {
            element: options.selector ?? "html",
            rect,
            visibleRect: rect,
            styles: {},
            overflow: [],
            blockedAssets: [],
            brokenAssets: [],
            truncated: false,
          };
          return { viewport, report, ...(options.crop ? { crop: rect, png } : {}) };
        }),
      ),
    renderCanvas: (board, bounds) =>
      render(`canvas:${board.seq}:${board.palette}:${bounds.x},${bounds.y}`).pipe(
        Effect.map((png) => ({ png, width: bounds.w, height: bounds.h, pixelsPerUnit: 1 })),
      ),
    renderMarkCrop: (mark, board) => {
      const card = board.cards.find((item) => item.id === mark.target.cardId);
      return render(`mark:${mark.id}:${card?.id ?? "floor"}:${board.palette}`);
    },
  };
  return {
    layer: Layer.succeed(CaptureService, shape),
    shape,
    renders,
    cardSizes,
    get status() {
      return state.status;
    },
    set status(next: CaptureStatus) {
      state.status = next;
    },
  };
};

interface Enrollment {
  readonly id: string;
  readonly userCode: string;
  readonly host: string;
  requestedScopes: ReadonlyArray<Scope>;
  readonly instance: InstanceId;
  status: EnrollmentStatus["status"];
  approvedBy?: InstanceId;
}

interface AuthState {
  counter: number;
  readonly enrollments: Map<string, Enrollment>;
  readonly grants: Map<string, AgentGrant>;
  readonly tokens: Map<string, InstanceId>;
  readonly humansByIp: ReadonlyMap<string, InstanceId>;
}

interface FakeAuthStore {
  readonly layer: Layer.Layer<AuthStore>;
  readonly shape: AuthStoreShape;
}

const pollIn = (state: AuthState, enrollmentId: string): Effect.Effect<EnrollmentStatus, NotFoundError> => {
  const enrollment = state.enrollments.get(enrollmentId);
  if (enrollment === undefined) return Effect.fail(new NotFoundError({ message: "unknown enrollment" }));
  const { id, instance, requestedScopes: scopes, status, approvedBy } = enrollment;
  if (status !== "approved") return Effect.succeed({ status });
  if (approvedBy === undefined) return Effect.succeed({ status: "denied" });
  const token = `tok-${id}`;
  const remote = isOAuthDelivery(id) ? { remoteMcp: true } : {};
  state.grants.set(instance, { instance, scopes, approvedBy, approvedAt: FIXED_NOW, ...remote });
  state.tokens.set(token, instance);
  enrollment.status = "claimed";
  return Effect.succeed({ status, token, instance, scopes });
};

const reviewable = (e: Enrollment) => e.status === "pending";

const approveIn = (
  state: AuthState,
  userCode: string,
  scopes: ReadonlyArray<Scope>,
  approver: InstanceId,
): Effect.Effect<Approval, NotFoundError> => {
  const enrollment = [...state.enrollments.values()].find((e) => e.userCode === userCode && reviewable(e));
  if (enrollment === undefined) return Effect.fail(new NotFoundError({ message: `no pending code ${userCode}` }));
  Object.assign(enrollment, { requestedScopes: scopes, approvedBy: approver, status: "approved" });
  return Effect.succeed({ instance: enrollment.instance, scopes, approvedBy: approver });
};

export const makeFakeAuthStore = (humans: ReadonlyMap<string, InstanceId> = new Map()): FakeAuthStore => {
  const state: AuthState = {
    counter: 0,
    enrollments: new Map(),
    grants: new Map(),
    tokens: new Map(),
    humansByIp: humans,
  };
  const shape: AuthStoreShape = {
    pending: () =>
      Effect.sync(() =>
        [...state.enrollments.values()].filter(reviewable).map(({ instance, userCode, host, requestedScopes }) => ({
          instance,
          userCode,
          host,
          requestedScopes,
          expiresAt: FIXED_NOW,
        })),
      ),
    deny: (code) =>
      Effect.sync(() => {
        const found = [...state.enrollments.values()].find((e) => e.userCode === code && reviewable(e));
        if (!found) return false;
        found.status = "denied";
        return true;
      }),
    enroll: (req) =>
      Effect.suspend((): Effect.Effect<EnrollmentTicket, ConflictError | UnavailableError> => {
        const instance = iid(`${req.name}@${req.label}`);
        const pending = [...state.enrollments.values()].filter((e) => e.status === "pending");
        const former = pending.find((e) => e.instance === instance);
        if (former || state.grants.has(instance)) {
          return Effect.fail(
            new ConflictError({ message: `${instance} is already enrolled`, currentBaseVersion: null }),
          );
        }
        if (pending.length >= MAX_PENDING_ENROLLMENTS) {
          return Effect.fail(
            new UnavailableError({
              message: `pending enrollment cap (${MAX_PENDING_ENROLLMENTS}) reached`,
              retryAfterSeconds: 60,
            }),
          );
        }
        state.counter += 1;
        const id = `enr-${state.counter}`;
        const userCode = `DESK-${String(state.counter).padStart(4, "0")}`;
        state.enrollments.set(id, {
          id,
          userCode,
          instance,
          host: req.host,
          requestedScopes: req.requestedScopes,
          status: "pending",
        });
        return Effect.succeed({
          enrollmentId: id,
          userCode,
          approveUrl: `/login?code=${userCode}`,
          expiresAt: FIXED_NOW,
        });
      }),
    pollEnrollment: (enrollmentId) => Effect.suspend(() => pollIn(state, enrollmentId)),
    approve: (userCode, scopes, approver) => Effect.suspend(() => approveIn(state, userCode, scopes, approver)),
    approveOAuth: (id, { instance, write, edit, replace }, approvedBy) =>
      Effect.suspend(() => {
        if (state.grants.get(instance)?.approvedAt !== replace)
          return Effect.fail(new ConflictError({ message: "Grant changed", currentBaseVersion: null }));
        const requestedScopes = grantScopes(write, edit);
        state.enrollments.set(id, {
          id,
          userCode: id,
          host: "",
          requestedScopes,
          instance,
          status: "approved",
          approvedBy,
        });
        return Effect.void;
      }),
    issue: (req, approvedBy) =>
      Effect.suspend(() => {
        const { instance } = req;
        const details = directGrant(req, approvedBy, state.grants.get(instance)?.approvedAt);
        if (!details) return Effect.fail(new ConflictError({ message: "Grant changed", currentBaseVersion: null }));
        const grant = { ...details, approvedAt: FIXED_NOW };
        const token = "agent-" + ++state.counter;
        for (const [key, owner] of state.tokens) if (owner === instance) state.tokens.delete(key);
        state.grants.set(instance, grant);
        state.tokens.set(token, instance);
        return Effect.succeed({ ...grant, token });
      }),
    revoke: (instance) =>
      Effect.sync(() => {
        const open = [...state.enrollments.values()].filter(
          (e) => e.instance === instance && (e.status === "pending" || e.status === "approved"),
        );
        for (const enrollment of open) enrollment.status = "denied";
        for (const [token, owner] of state.tokens) if (owner === instance) state.tokens.delete(token);
        return state.grants.delete(instance) || open.length > 0;
      }),
    listGrants: () => Effect.sync(() => [...state.grants.values()]),
    isRevoked: ({ instance, grantedAt }) =>
      grantedAt !== undefined && state.grants.get(instance)?.approvedAt !== grantedAt,
    verifyBearer: (token) =>
      Effect.sync(() => {
        const grant = state.grants.get(state.tokens.get(token) ?? "");
        return grant === undefined
          ? null
          : {
              kind: "agent",
              instance: grant.instance,
              scopes: new Set(grant.scopes),
              grantedAt: grant.approvedAt,
              ...(grant.apiOnly ? { apiOnly: true } : {}),
              ...(grant.remoteMcp ? { remoteMcp: true } : {}),
            };
      }),
    whois: (ip) =>
      Effect.sync(() => {
        const instance = state.humansByIp.get(ip);
        return instance === undefined ? null : { kind: "human", instance, scopes: new Set(SCOPES) };
      }),
  };
  return { layer: Layer.succeed(AuthStore, shape), shape };
};

interface RecordedDelivery {
  readonly method: string | undefined;
  readonly redirect: RequestRedirect | undefined;
  readonly url: string;
  readonly body: string;
  readonly headers: Record<string, string>;
}

export const recordingFetch = (
  fail = false,
  reply: () => Response | Promise<Response> = () => new Response(null, { status: 204 }),
) => {
  const deliveries: RecordedDelivery[] = [];
  const waiters: Array<() => void> = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    deliveries.push({
      url: String(input),
      method: init?.method,
      redirect: init?.redirect,
      body: String(init?.body),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });
    for (const wake of waiters.splice(0)) wake();
    if (fail) throw new TypeError("connection refused");
    return reply();
  };
  const count = async (n: number): Promise<ReadonlyArray<RecordedDelivery>> => {
    while (deliveries.length < n) await new Promise<void>((wake) => waiters.push(wake));
    return deliveries;
  };
  const next = async (): Promise<RecordedDelivery> => {
    const seen = deliveries.length;
    const all = await count(seen + 1);
    return all[seen] as RecordedDelivery;
  };
  return { fetchImpl, deliveries, next, count };
};

export const webhookReg = (url: string, overrides: Partial<WebhookRegistration> = {}): WebhookRegistration => ({
  ...registrationOf({ url, events: ["mark.created"] }),
  ...overrides,
});

interface FakeEventBus {
  readonly layer: Layer.Layer<EventBus>;
  readonly shape: EventBusShape;
  readonly log: DeskEvent[];
  readonly webhooks: Map<string, WebhookRecord>;
}

const webhookHostAllowed = (url: string): boolean => {
  const host = URL.parse(url)?.hostname.replace(/^\[|\]$/g, "") ?? "";
  return host !== "" && (isTailnetOrLoopbackIp(host) || host === "localhost" || host.endsWith(".ts.net"));
};

export const makeFakeEventBus = (): FakeEventBus => {
  const log: DeskEvent[] = [];
  const cursors = new Map<string, number>();
  const webhooks = new Map<string, WebhookRecord>();
  const pubsub = Effect.runSync(PubSub.unbounded<DeskEvent>());
  const shape: EventBusShape = {
    publish: (event) =>
      Effect.suspend(() => {
        log.push(event);
        return PubSub.publish(pubsub, event);
      }).pipe(Effect.asVoid),
    subscribe: (since, exclude) =>
      Stream.suspend(() => Stream.concat(Stream.fromIterable([...log]), Stream.fromPubSub(pubsub))).pipe(
        Stream.filter((event) => event.seq > since && event.instance !== exclude),
      ),
    replay: (since) =>
      Effect.sync(() => ({ events: log.filter((event) => event.seq > since), head: log.at(-1)?.seq ?? 0, floor: 0 })),
    feedbackCursor: (instance) => Effect.sync(() => cursors.get(instance) ?? 0),
    advanceFeedbackCursor: (instance, seq) =>
      Effect.sync(() => {
        const previous = cursors.get(instance) ?? 0;
        cursors.set(instance, Math.max(previous, seq));
        return previous;
      }),
    registerWebhook: (req, instance) =>
      Effect.suspend(() => {
        if (!webhookHostAllowed(req.url)) {
          return Effect.fail(
            new BadRequestError({
              message: "webhook destinations must be loopback or tailnet",
              issues: [{ path: "url", message: "not a tailnet or loopback host" }],
            }),
          );
        }
        const id = req.id ?? `wh-${webhooks.size + 1}`;
        const record = { ...req, id, instance, createdAt: FIXED_NOW, secret: req.secret ?? `whsec-${id}` };
        webhooks.set(id, record);
        return Effect.succeed(record);
      }),
    deleteWebhook: (id, instance) =>
      Effect.sync(() => {
        if (webhooks.get(id)?.instance !== instance) return false;
        return webhooks.delete(id);
      }),
    dropWebhooks: (instance) =>
      Effect.sync(() => {
        for (const [id, hook] of webhooks) if (hook.instance === instance) webhooks.delete(id);
      }),
  };
  return { layer: Layer.succeed(EventBus, shape), shape, log, webhooks };
};

export const makeEvent = (seq: number, overrides: Partial<Omit<DeskEvent, "seq">> = {}): DeskEvent => ({
  seq,
  type: "card.written",
  instance: agentCaller.instance,
  at: FIXED_NOW,
  cardId: cid("welcome"),
  markId: null,
  ...overrides,
});

export interface FakeWorkspaceStore {
  readonly layer: Layer.Layer<WorkspaceStore>;
  readonly shape: WorkspaceStoreShape;
  readonly registry: () => WorkspaceRegistry;
  readonly boards: Map<string, BoardPorts>;
  readonly opened: string[];
  readonly closed: string[];
  readonly dropped: string[];
  readonly droppedReservations: Array<readonly [instance: string, boards: ReadonlyArray<string>]>;
  readonly threads: ReadonlyArray<readonly [board: string, url: string, instance: string]>;
  readonly threadSeqs: Map<string, number>;
  readonly receivers: Map<string, { receiver: string; seq: number }>;
}

export const makeFakeWorkspaceStore = (seed: WorkspaceRegistry = seedRegistry(FIXED_NOW)): FakeWorkspaceStore => {
  let registry = seed;
  const boards = new Map<string, BoardPorts>();
  const opened: string[] = [];
  const closed: string[] = [];
  const dropped: string[] = [];
  const droppedReservations: FakeWorkspaceStore["droppedReservations"] = [];
  const threads: Array<readonly [board: string, url: string, instance: string]> = [];
  const threadSeqs = new Map<string, number>();
  const receivers = new Map<string, { receiver: string; seq: number }>();
  const keepThreads = (keep: (thread: (typeof threads)[number]) => boolean) =>
    Effect.sync(() => void threads.splice(0, threads.length, ...threads.filter(keep)));
  const shape: WorkspaceStoreShape = {
    threads: {
      connect: (id, url, instance) =>
        keepThreads(([board]) => board !== id).pipe(Effect.map(() => void threads.push([id, url, instance]))),
      listen: (id, { receiver, seq, claims }) =>
        Effect.sync(() => {
          if (threads.some(([board]) => board === id)) return { isReceiver: false, seq: threadSeqs.get(id) ?? 0 };
          const held = receivers.get(id) ?? { receiver, seq: seq ?? 0 };
          const isSame = held.receiver === receiver;
          if (!isSame && !claims) return { isReceiver: false, seq: held.seq };
          receivers.set(id, { receiver, seq: held.seq });
          return { isReceiver: true, seq: isSame ? seq : held.seq };
        }),
      handOver: (id, receiver, seq) =>
        Effect.sync(() => {
          if (receivers.get(id)?.receiver !== receiver) return false;
          receivers.set(id, { receiver, seq });
          return true;
        }),
      disconnect: (id, url) => keepThreads((thread) => thread[0] !== id || thread[1] !== url),
      dropAll: (instance) => keepThreads((thread) => thread[2] !== instance),
      deliver: () => Effect.void,
    },
    read: () => Effect.sync(() => registry),
    update: (change) =>
      Effect.tap(change(registry), ([next]) =>
        Effect.sync(() => {
          registry = next;
        }),
      ),
    openBoard: (id, defaultPalette) =>
      Effect.gen(function* () {
        const ports = boards.get(id) ?? {
          store: makeFakeBoardStore(defaultPalette === undefined ? {} : { palette: defaultPalette }).shape,
          bus: makeFakeEventBus().shape,
        };
        boards.set(id, ports);
        opened.push(id);
        yield* Effect.addFinalizer(() => Effect.sync(() => closed.push(id)));
        return ports;
      }),
    dropBoard: (id) =>
      Effect.sync(() => {
        boards.delete(id);
        dropped.push(id);
      }),
    dropReservations: (ids, instance) => Effect.sync(() => void droppedReservations.push([instance, ids])),
  };
  return {
    layer: Layer.succeed(WorkspaceStore, shape),
    shape,
    registry: () => registry,
    boards,
    opened,
    closed,
    dropped,
    droppedReservations,
    threads,
    threadSeqs,
    receivers,
  };
};

interface FakeAssetFile {
  readonly bytes: Uint8Array;
  accessedMs: number;
  readonly size: number;
}

interface FakeAssetStore {
  readonly layer: Layer.Layer<AssetStore>;
  readonly shape: AssetStoreShape;
  readonly files: Map<string, FakeAssetFile>;
  readonly clock: { now: number };
}

export const makeFakeAssetStore = (
  seed: ReadonlyArray<readonly [name: string, bytes: Uint8Array, accessedMs: number, size?: number]> = [],
): FakeAssetStore => {
  const files = new Map<string, FakeAssetFile>(
    seed.map(([name, bytes, accessedMs, size = bytes.byteLength]) => [name, { bytes, accessedMs, size }]),
  );
  const clock = { now: Math.max(0, ...seed.map(([, , accessedMs]) => accessedMs)) };
  const tick = (): number => {
    clock.now += 1;
    return clock.now;
  };
  const touch = (name: string): boolean => {
    const file = files.get(name);
    if (file !== undefined) file.accessedMs = tick();
    return file !== undefined;
  };
  const shape: AssetStoreShape = {
    read: (name) => Effect.sync(() => (touch(name) ? (files.get(name)?.bytes ?? null) : null)),
    open: (name) =>
      Effect.sync(() => {
        if (!touch(name)) return null;
        const file = files.get(name);
        if (file === undefined) return null;
        const bytes = file.bytes;
        return {
          size: bytes.byteLength,
          etag: `"${name}-${bytes.byteLength}"`,
          stream: (range) => Readable.from([range === undefined ? bytes : bytes.subarray(range.start, range.end + 1)]),
        };
      }),
    touch: (name) => Effect.sync(() => touch(name)),
    list: () =>
      Effect.sync(() => [...files].map(([name, file]) => ({ name, bytes: file.size, accessedMs: file.accessedMs }))),
    write: (name, bytes) =>
      Effect.sync(() => {
        files.set(name, { bytes, accessedMs: tick(), size: bytes.byteLength });
      }),
    remove: (name) =>
      Effect.sync(() => {
        files.delete(name);
      }),
  };
  return { layer: Layer.succeed(AssetStore, shape), shape, files, clock };
};

export const runWorkspace = (
  layer: Layer.Layer<DeskPorts | WorkspaceStore>,
  getHeldConnections: () => number = () => 0,
  opts: {
    readonly layer?: Layer.Layer<AssetStore>;
    readonly budgetBytes?: number;
    readonly onEvent?: BoardEventTap;
  } = {},
): { readonly workspace: WorkspaceHandlers; readonly scope: EffectScope.Closeable } => {
  const scope = Effect.runSync(EffectScope.make());
  const assetLayer = opts.layer ?? makeFakeAssetStore().layer;
  const workspace = Effect.runSync(
    makeWorkspaceHandlers({
      getHeldConnections,
      ...(opts.budgetBytes === undefined ? {} : { assetBudgetBytes: opts.budgetBytes }),
      ...(opts.onEvent === undefined ? {} : { onEvent: opts.onEvent }),
    }).pipe(EffectScope.provide(scope), Effect.provide(Layer.merge(layer, assetLayer))),
  );
  return { workspace, scope };
};
