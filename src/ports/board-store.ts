import { Context, type Effect } from "effect";
import type {
  CardRevision,
  DeskEvent,
  ForkCardRequest,
  EditCardRequest,
  PatchFrameRequest,
  SubmitFeedbackRequest,
} from "../domain/api.ts";
import type { Scene } from "../domain/placement.ts";
import type { TraceStep } from "../domain/trace.ts";
import type { BoardRestoreView, BoardSnapshotSummary } from "../domain/views.ts";
import type {
  BaseVersion,
  BoardState,
  BoardSummary,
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
import type { BadRequestError, ConflictError, InternalError, NotFoundError, PayloadTooLargeError } from "./errors.ts";

export interface CommitCardInput {
  readonly id: CardId;
  readonly kind: CardKind;
  /** Omitted keeps the card's latest title; a new card falls back to its id. */
  readonly title: string | undefined;
  readonly content: string;
  /** `null` creates; a mismatch with the stored version fails with `ConflictError`. */
  readonly baseVersion: BaseVersion | null;
  readonly frame: Frame | undefined;
  /**
   * Picks where a new card lands when `frame` is omitted, from the latest board in the write transaction. Not part of
   * the request, so it stays out of the idempotency fingerprint.
   */
  readonly placement?: ((latest: Scene) => Frame) | undefined;
  readonly edges: ReadonlyArray<Edge> | undefined;
  readonly kits?: ReadonlyArray<HtmlKit> | undefined;
  readonly meta?: CardMeta | undefined;
  readonly message: string;
  readonly author: InstanceId;
  readonly idempotencyKey: string;
  /** What a retry must repeat to replay, when the fields above come from outside the request. Defaults to the fields. */
  readonly request?: unknown;
}

export interface RevertCardInput {
  readonly cardId: CardId;
  readonly targetSha: string;
  readonly author: InstanceId;
  readonly idempotencyKey: string;
}

/** The control layer supplies the event for a single write so it can commit alongside the board. */
export type MutationEvent<A> = (value: A, nextSeq: number) => DeskEvent | null;

export interface Submission {
  readonly seq: number;
  readonly submittedAt: string;
  readonly markIds: readonly MarkId[];
  readonly replayed: boolean;
}

export interface MarkUpdate {
  readonly mark: MarkRecord;
  readonly changed: boolean;
}

export interface EdgeUpdate {
  readonly changed: boolean;
  readonly edges: ReadonlyArray<Edge>;
  readonly seq: number;
}

export type CanvasEdit = Partial<Pick<BoardState, "canvasShapes" | "canvasFrames" | "agentPrimitives">>;

/** Board persistence: one transaction per mutation, serialized per board; the store owns `seq`. */
export interface BoardStoreShape {
  /** Lock-free read of the latest committed board state; reflects every awaited write (read-your-writes). */
  readonly snapshot: () => Effect.Effect<BoardState, InternalError>;
  /**
   * Optional body-free board read for callers that only need metadata (board list, marks, annotations, workspace).
   * Reflects every awaited write with the same freshness guarantees as `snapshot`.
   */
  readonly snapshotMeta?: () => Effect.Effect<BoardSummary, InternalError>;
  readonly getCard: (id: CardId) => Effect.Effect<CardRecord | null, InternalError>;
  /** Optional batch card read that loads only the requested cards' bodies from one consistent board snapshot. */
  readonly getCards?: (ids: ReadonlyArray<CardId>) => Effect.Effect<ReadonlyArray<CardRecord>, InternalError>;
  /**
   * Replays the stored result for a repeated `(author, idempotencyKey)` with the same payload. Edges that break the
   * tree fail with `BadRequestError`, here and in `placeCard` and `setEdge`.
   */
  readonly commitCard: (
    input: CommitCardInput,
    eventOf?: MutationEvent<CardRecord>,
  ) => Effect.Effect<CardRecord, BadRequestError | ConflictError | InternalError>;
  /**
   * Creates the card that `build` derives from the latest source. A retry with the same request replays the first
   * result even after the source was edited or deleted.
   */
  readonly deriveCard: (
    request: typeof ForkCardRequest.Type | (EditCardRequest & { readonly sourceId: CardId }),
    author: InstanceId,
    build: (
      source: CardRecord,
    ) => Omit<CommitCardInput, "author" | "idempotencyKey"> | BadRequestError | ConflictError | PayloadTooLargeError,
    eventOf?: MutationEvent<CardRecord>,
  ) => Effect.Effect<
    CardRecord,
    BadRequestError | ConflictError | NotFoundError | PayloadTooLargeError | InternalError
  >;
  readonly placeCard: (
    id: CardId,
    patch: PatchFrameRequest,
    author: InstanceId,
    eventOf?: MutationEvent<CardRecord | null>,
  ) => Effect.Effect<CardRecord | null, BadRequestError | InternalError>;
  /**
   * A browser's settled content height for an `auto` card: clamped to the kind's envelope and written to
   * the current state without an Activity entry. `changed: false` when the card is
   * `fixed` or the height moved less than the hysteresis; `null` when the card is unknown.
   */
  readonly syncAutoFitHeight: (
    id: CardId,
    height: number | undefined,
    eventOf?: MutationEvent<{ readonly card: CardRecord; readonly changed: boolean } | null>,
  ) => Effect.Effect<{ readonly card: CardRecord; readonly changed: boolean } | null, InternalError>;
  /** Removes the card, and every edge touching it in one commit; `deleted: false` when unknown. */
  readonly deleteCard: (
    id: CardId,
    author: InstanceId,
    eventOf?: MutationEvent<{ readonly deleted: boolean; readonly seq: number }>,
  ) => Effect.Effect<{ readonly deleted: boolean; readonly seq: number }, InternalError>;
  readonly history: (id: CardId, limit: number) => Effect.Effect<ReadonlyArray<CardRevision> | null, InternalError>;
  /** The card's content as of commit `sha`; `null` when the card is unknown or `sha` does not hold it. */
  readonly contentAt: (id: CardId, sha: string) => Effect.Effect<string | null, InternalError>;
  readonly revertCard: (
    input: RevertCardInput,
    eventOf?: MutationEvent<CardRecord | null>,
  ) => Effect.Effect<CardRecord | null, BadRequestError | ConflictError | InternalError>;
  /** Board-level commits, newest first, at most `limit`; empty before the first commit. */
  readonly boardHistory: (limit: number) => Effect.Effect<ReadonlyArray<BoardSnapshotSummary>, InternalError>;
  /**
   * Rewrites the board to its state at `targetSha` in one forward commit (`seq` keeps climbing);
   * `null` when `targetSha` is not in this board's history.
   */
  readonly restoreBoard: (
    targetSha: string,
    author: InstanceId,
    eventOf?: MutationEvent<BoardRestoreView | null>,
  ) => Effect.Effect<BoardRestoreView | null, InternalError>;
  /**
   * Allocates the next mark id, inserts the mark, and commits it in one atomic write. A repeated
   * `(author, idempotencyKey)` saves nothing and returns the mark it made before, even if the mark was edited since.
   */
  readonly createMark: (
    mark: Omit<MarkRecord, "id" | "seq">,
    eventOf?: MutationEvent<{ readonly mark: MarkRecord; readonly replayed: boolean }>,
  ) => Effect.Effect<{ readonly mark: MarkRecord; readonly replayed: boolean }, InternalError>;
  /** Seeds tests: replaces the whole mark, so product code changes marks with `updateMark` instead. */
  readonly saveMark: (
    mark: Omit<MarkRecord, "seq">,
    eventOf?: MutationEvent<MarkRecord>,
  ) => Effect.Effect<MarkRecord, InternalError>;
  /**
   * Replaces a mark with `change(latest)` in the write transaction, so a change that lands first is never lost.
   * Returning the same record saves nothing (`changed: false`); `null` when the mark is unknown.
   */
  readonly updateMark: (
    id: MarkId,
    change: (latest: MarkRecord) => MarkRecord,
    eventOf?: MutationEvent<MarkUpdate | null>,
  ) => Effect.Effect<MarkUpdate | null, InternalError>;
  /**
   * Store the original submission receipt with the review, even across daemon restarts. When the request names no marks,
   * `ids` already sent by another review are left out, and a review left with nothing to say saves nothing.
   */
  readonly submitMarks: (
    ids: ReadonlyArray<MarkId>,
    submittedAt: string,
    author: InstanceId,
    request: SubmitFeedbackRequest,
    eventOf?: MutationEvent<Submission>,
  ) => Effect.Effect<Submission, InternalError | ConflictError>;
  readonly readMarks: () => Effect.Effect<ReadonlyArray<MarkRecord>, InternalError>;
  readonly getMark: (id: MarkId) => Effect.Effect<MarkRecord | null, InternalError>;
  readonly nextMarkId: () => Effect.Effect<MarkId, InternalError>;
  readonly setPalette: (
    palette: Palette,
    author: InstanceId,
    eventOf?: MutationEvent<number>,
  ) => Effect.Effect<number, InternalError>;
  /**
   * Adds (`connect: true`) or removes one lineage edge between two cards on the board, in one commit; a no-op skips the
   * commit and keeps `seq`.
   */
  readonly setEdge: (
    edge: EdgeChange,
    connect: boolean,
    author: InstanceId,
    eventOf?: MutationEvent<EdgeUpdate>,
  ) => Effect.Effect<EdgeUpdate, BadRequestError | NotFoundError | InternalError>;
  /**
   * Replaces the canvas lists that `change(latest)` returns, in the write transaction, so an edit never drops one that
   * landed first. Saves nothing when `change` fails.
   */
  readonly updateCanvas: <A extends CanvasEdit>(
    change: (latest: Scene) => Effect.Effect<A, BadRequestError | NotFoundError>,
    message: string,
    author: InstanceId,
    eventOf?: MutationEvent<A & { readonly seq: number }>,
  ) => Effect.Effect<A & { readonly seq: number }, BadRequestError | NotFoundError | InternalError>;
  /** Replaces every human canvas shape and grouping frame in one commit and returns the new `seq`. */
  readonly setHumanCanvas: (
    ink: ReadonlyArray<CanvasShape>,
    frames: ReadonlyArray<CanvasFrame>,
    author: InstanceId,
    eventOf?: MutationEvent<number>,
  ) => Effect.Effect<number, InternalError>;
  /** The board's agent trace, oldest first: stored outside Activity without moving `seq`. */
  readonly readTrace: () => Effect.Effect<ReadonlyArray<TraceStep>, InternalError>;
  /** Replaces the stored trace with `update(current)` atomically and returns the new steps. */
  readonly updateTrace: (
    update: (current: ReadonlyArray<TraceStep>) => ReadonlyArray<TraceStep>,
  ) => Effect.Effect<ReadonlyArray<TraceStep>, InternalError>;
}

/** Reads board metadata without loading card bodies when the store supports `snapshotMeta`. */
export const readBoardMeta = (store: BoardStoreShape): Effect.Effect<BoardSummary, InternalError> =>
  store.snapshotMeta === undefined ? store.snapshot() : store.snapshotMeta();

export class BoardStore extends Context.Service<BoardStore, BoardStoreShape>()("draugh/ports/board-store/BoardStore") {}
