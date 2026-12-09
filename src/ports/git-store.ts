import { Context, type Effect } from "effect";
import type { CardRevision, PatchFrameRequest } from "../domain/api.ts";
import type { TraceStep } from "../domain/trace.ts";
import type { BoardRestoreView, BoardSnapshotSummary } from "../domain/views.ts";
import type {
  AgentPrimitive,
  BaseVersion,
  BoardState,
  CanvasFrame,
  CanvasShape,
  CardId,
  CardKind,
  CardMeta,
  CardRecord,
  Edge,
  EdgeChange,
  Frame,
  HtmlKit,
  InstanceId,
  MarkId,
  MarkRecord,
  Palette,
} from "../domain/board.ts";
import type { ConflictError, InternalError } from "./errors.ts";

export interface CommitCardInput {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly title: string;
  readonly content: string;
  /** `null` creates; a mismatch with the stored version fails with `ConflictError`. */
  readonly baseVersion: BaseVersion | null;
  readonly frame: Frame | undefined;
  /**
   * Where a new card lands when `frame` is omitted. Derived from the board, not the request, so it stays out of the
   * idempotency fingerprint: a retried create replays the first write instead of conflicting with a fresh spot.
   */
  readonly placement?: Frame | undefined;
  readonly edges: ReadonlyArray<Edge> | undefined;
  readonly kits?: ReadonlyArray<HtmlKit> | undefined;
  readonly meta?: CardMeta | undefined;
  readonly message: string;
  readonly author: InstanceId;
  readonly idempotencyKey: string;
}

export interface RevertCardInput {
  readonly cardId: CardId;
  readonly targetSha: string;
  readonly author: InstanceId;
  readonly idempotencyKey: string;
}

/** Board persistence: one git commit per mutation, serialized behind `Semaphore(1)`; the store owns `seq`. */
export interface GitBoardStoreShape {
  /** Lock-free read of the latest committed board state; reflects every awaited write (read-your-writes). */
  readonly snapshot: () => Effect.Effect<BoardState, InternalError>;
  readonly getCard: (id: CardId) => Effect.Effect<CardRecord | null, InternalError>;
  /** Replays the stored result for a repeated `(author, idempotencyKey)` with the same payload. */
  readonly commitCard: (input: CommitCardInput) => Effect.Effect<CardRecord, ConflictError | InternalError>;
  readonly placeCard: (
    id: CardId,
    patch: PatchFrameRequest,
    author: InstanceId,
  ) => Effect.Effect<CardRecord | null, InternalError>;
  /**
   * A browser's settled content height for an `auto` card: clamped to the kind's envelope and written to
   * `board.json` without a git commit (the next real commit folds it in). `changed: false` when the card is
   * `fixed` or the height moved less than the hysteresis; `null` when the card is unknown.
   */
  readonly syncAutoFitHeight: (
    id: CardId,
    height: number | undefined,
  ) => Effect.Effect<{ readonly card: CardRecord; readonly changed: boolean } | null, InternalError>;
  /** Removes the card file, the card, and every edge touching it in one commit; `deleted: false` when unknown. */
  readonly deleteCard: (
    id: CardId,
    author: InstanceId,
  ) => Effect.Effect<{ readonly deleted: boolean; readonly seq: number }, InternalError>;
  readonly history: (id: CardId, limit: number) => Effect.Effect<ReadonlyArray<CardRevision> | null, InternalError>;
  /** The card file's content as of commit `sha`; `null` when the card is unknown or `sha` does not hold it. */
  readonly contentAt: (id: CardId, sha: string) => Effect.Effect<string | null, InternalError>;
  readonly revertCard: (input: RevertCardInput) => Effect.Effect<CardRecord | null, ConflictError | InternalError>;
  /** Board-level commits, newest first, at most `limit`; empty before the first commit. */
  readonly boardHistory: (limit: number) => Effect.Effect<ReadonlyArray<BoardSnapshotSummary>, InternalError>;
  /**
   * Rewrites the board to its state at `targetSha` in one forward commit (`seq` keeps climbing);
   * `null` when `targetSha` is not in this board's history.
   */
  readonly restoreBoard: (
    targetSha: string,
    author: InstanceId,
  ) => Effect.Effect<BoardRestoreView | null, InternalError>;
  /** Allocates the next mark id, inserts the mark, and commits it in one atomic write. */
  readonly createMark: (mark: Omit<MarkRecord, "id" | "seq">) => Effect.Effect<MarkRecord, InternalError>;
  /** Inserts or replaces a mark and assigns it the next `seq`. */
  readonly saveMark: (mark: Omit<MarkRecord, "seq">) => Effect.Effect<MarkRecord, InternalError>;
  /** Stamps `submittedAt` on `ids` in one commit and returns the new `seq`. */
  readonly submitMarks: (
    ids: ReadonlyArray<MarkId>,
    submittedAt: string,
    author: InstanceId,
  ) => Effect.Effect<number, InternalError>;
  readonly getMark: (id: MarkId) => Effect.Effect<MarkRecord | null, InternalError>;
  readonly nextMarkId: () => Effect.Effect<MarkId, InternalError>;
  readonly setPalette: (palette: Palette, author: InstanceId) => Effect.Effect<number, InternalError>;
  /** Adds (`connect: true`) or removes one lineage edge in one commit; a no-op skips the commit and keeps `seq`. */
  readonly setEdge: (
    edge: EdgeChange,
    connect: boolean,
    author: InstanceId,
  ) => Effect.Effect<{ readonly edges: ReadonlyArray<Edge>; readonly seq: number }, InternalError>;
  /** Replaces every agent canvas primitive in one commit and returns the new `seq`. */
  readonly setAgentPrimitives: (
    primitives: ReadonlyArray<AgentPrimitive>,
    author: InstanceId,
  ) => Effect.Effect<number, InternalError>;
  /** Replaces every human canvas shape and grouping frame in one commit and returns the new `seq`. */
  readonly setHumanCanvas: (
    ink: ReadonlyArray<CanvasShape>,
    frames: ReadonlyArray<CanvasFrame>,
    author: InstanceId,
  ) => Effect.Effect<number, InternalError>;
  /** The board's agent trace, oldest first: a `trace.json` side file that is never committed and never moves `seq`. */
  readonly readTrace: () => Effect.Effect<ReadonlyArray<TraceStep>, InternalError>;
  /** Replaces the stored trace with `update(current)` atomically and returns the new steps. */
  readonly updateTrace: (
    update: (current: ReadonlyArray<TraceStep>) => ReadonlyArray<TraceStep>,
  ) => Effect.Effect<ReadonlyArray<TraceStep>, InternalError>;
}

export class GitBoardStore extends Context.Service<GitBoardStore, GitBoardStoreShape>()(
  "draugh/ports/git-store/GitBoardStore",
) {}
