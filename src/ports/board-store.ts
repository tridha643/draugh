import { Context, type Effect } from "effect";
import type {
  CardRevision,
  CreateInstancesRequest,
  DeskEvent,
  ForkCardRequest,
  EditCardRequest,
  PatchFrameRequest,
  SubmitFeedbackRequest,
} from "../domain/api.ts";
import type { HexEvidence } from "../domain/hex.ts";
import type { Scene } from "../domain/placement.ts";
import type { TraceStep } from "../domain/trace.ts";
import type { BoardRestoreView, BoardSnapshotSummary } from "../domain/views.ts";
import type { BaseVersion, CardId, InstanceId, MarkId } from "../domain/board-ids.ts";
import type { BoardState, BoardSummary, CardRecord, CardSummary, Frame, Palette } from "../domain/board.ts";
import type { CanvasFrame, CanvasShape } from "../domain/canvas-shapes.ts";
import type { CardKind, CardMeta, HtmlKit } from "../domain/card-meta.ts";
import type { Edge, EdgeChange } from "../domain/card-edges.ts";
import type { MarkRecord } from "../domain/mark-record.ts";
import type { Hold } from "../domain/reservation-hold.ts";
import type { Reservation, ReservationTarget } from "../domain/reservations.ts";
import type {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  PayloadTooLargeError,
} from "./errors.ts";

export interface CommitCardInput {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly title: string | undefined;
  readonly content: string;
  readonly baseVersion: BaseVersion | null;
  readonly frame: Frame | undefined;
  readonly placement?: ((latest: Scene) => Frame) | undefined;
  readonly edges: ReadonlyArray<Edge> | undefined;
  readonly kits?: ReadonlyArray<HtmlKit> | undefined;
  readonly meta?: CardMeta | undefined;
  readonly message: string;
  readonly author: InstanceId;
  readonly idempotencyKey: string;
  readonly request?: unknown;
}

interface RevertCardInput {
  readonly cardId: CardId;
  readonly targetSha: string;
  readonly author: InstanceId;
  readonly idempotencyKey: string;
}

export type MutationEvent<A> = (value: A, nextSeq: number) => DeskEvent | null;

export type Submission = {
  readonly seq: number;
  readonly submittedAt: string;
  readonly markIds: readonly MarkId[];
} & ({ readonly replayed: true } | { readonly replayed: false; readonly marks: ReadonlyArray<MarkRecord> });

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

export interface BoardStoreShape {
  readonly snapshot: () => Effect.Effect<BoardState, InternalError>;
  readonly snapshotMeta?: () => Effect.Effect<BoardSummary, InternalError>;
  readonly getCard: (id: CardId) => Effect.Effect<CardRecord | null, InternalError>;
  readonly getCards?: (ids: ReadonlyArray<CardId>) => Effect.Effect<ReadonlyArray<CardRecord>, InternalError>;
  readonly commitCard: (
    input: CommitCardInput,
    eventOf?: MutationEvent<CardRecord>,
  ) => Effect.Effect<CardRecord, BadRequestError | ConflictError | InternalError>;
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
  readonly deriveCards: (
    request: typeof CreateInstancesRequest.Type,
    author: InstanceId,
    build: (
      source: CardRecord,
      latest: Scene,
    ) => ReadonlyArray<Omit<CommitCardInput, "author" | "idempotencyKey">> | BadRequestError,
    eventOf: MutationEvent<CardRecord>,
  ) => Effect.Effect<ReadonlyArray<CardRecord>, BadRequestError | ConflictError | NotFoundError | InternalError>;
  readonly placeCard: (
    id: CardId,
    patch: PatchFrameRequest,
    author: InstanceId,
    eventOf?: MutationEvent<CardSummary | null>,
  ) => Effect.Effect<CardSummary | null, BadRequestError | ConflictError | InternalError>;
  readonly syncAutoFitHeight: (
    id: CardId,
    height: number | undefined,
    eventOf?: MutationEvent<{ readonly card: CardSummary; readonly changed: boolean } | null>,
  ) => Effect.Effect<{ readonly card: CardSummary; readonly changed: boolean } | null, InternalError>;
  readonly deleteCard: (
    id: CardId,
    author: InstanceId,
    eventOf?: MutationEvent<{ readonly deleted: boolean; readonly seq: number }>,
  ) => Effect.Effect<{ readonly deleted: boolean; readonly seq: number }, InternalError>;
  readonly history: (id: CardId, limit: number) => Effect.Effect<ReadonlyArray<CardRevision> | null, InternalError>;
  readonly contentAt: (id: CardId, sha: string) => Effect.Effect<string | null, InternalError>;
  readonly revertCard: (
    input: RevertCardInput,
    eventOf?: MutationEvent<CardRecord | null>,
  ) => Effect.Effect<CardRecord | null, BadRequestError | ConflictError | InternalError>;
  readonly boardHistory: (limit: number) => Effect.Effect<ReadonlyArray<BoardSnapshotSummary>, InternalError>;
  readonly restoreBoard: (
    targetSha: string,
    author: InstanceId,
    eventOf?: MutationEvent<BoardRestoreView | null>,
  ) => Effect.Effect<BoardRestoreView | null, InternalError>;
  readonly createMark: (
    mark: Omit<MarkRecord, "id" | "seq">,
    eventOf?: MutationEvent<{ readonly mark: MarkRecord; readonly replayed: boolean }>,
  ) => Effect.Effect<{ readonly mark: MarkRecord; readonly replayed: boolean }, InternalError | NotFoundError>;
  readonly seedMark: (
    mark: Omit<MarkRecord, "seq">,
    eventOf?: MutationEvent<MarkRecord>,
  ) => Effect.Effect<MarkRecord, InternalError>;
  readonly updateMark: (
    id: MarkId,
    change: (latest: MarkRecord) => MarkRecord,
    eventOf?: MutationEvent<MarkUpdate | null>,
  ) => Effect.Effect<MarkUpdate | null, InternalError | NotFoundError>;
  readonly submitMarks: (
    ids: ReadonlyArray<MarkId>,
    submittedAt: string,
    author: InstanceId,
    request: SubmitFeedbackRequest & { readonly hex?: HexEvidence },
    eventOf?: MutationEvent<Submission>,
  ) => Effect.Effect<Submission, InternalError | ConflictError | BadRequestError | NotFoundError>;
  readonly readMarks: () => Effect.Effect<ReadonlyArray<MarkRecord>, InternalError>;
  readonly getMark: (id: MarkId) => Effect.Effect<MarkRecord | null, InternalError>;
  readonly nextMarkId: () => Effect.Effect<MarkId, InternalError>;
  readonly setPalette: (
    palette: Palette,
    author: InstanceId,
    eventOf?: MutationEvent<number>,
  ) => Effect.Effect<number, InternalError>;
  readonly setEdge: (
    edge: EdgeChange,
    connect: boolean,
    author: InstanceId,
    eventOf?: MutationEvent<EdgeUpdate>,
  ) => Effect.Effect<EdgeUpdate, BadRequestError | NotFoundError | InternalError>;
  readonly updateCanvas: <A extends CanvasEdit>(
    change: (latest: Scene, seq: number) => Effect.Effect<A, BadRequestError | NotFoundError | ConflictError>,
    message: string,
    author: InstanceId,
    eventOf?: MutationEvent<A & { readonly seq: number }>,
  ) => Effect.Effect<A & { readonly seq: number }, BadRequestError | NotFoundError | ConflictError | InternalError>;
  readonly setHumanCanvas: (
    ink: ReadonlyArray<CanvasShape>,
    frames: ReadonlyArray<CanvasFrame>,
    author: InstanceId,
    eventOf?: MutationEvent<number>,
  ) => Effect.Effect<number, InternalError>;
  readonly readTrace: () => Effect.Effect<ReadonlyArray<TraceStep>, InternalError>;
  readonly updateTrace: (
    update: (current: ReadonlyArray<TraceStep>) => ReadonlyArray<TraceStep>,
  ) => Effect.Effect<ReadonlyArray<TraceStep>, InternalError>;
  readonly readReservations: (now: string) => Effect.Effect<ReadonlyArray<Reservation>, InternalError>;
  readonly changeReservation: (
    target: ReservationTarget,
    change: (saved: Hold | null, isOnBoard: boolean) => Hold | null | ConflictError | ForbiddenError | NotFoundError,
  ) => Effect.Effect<Hold | null, ConflictError | ForbiddenError | InternalError | NotFoundError>;
}

export const readBoardMeta = (store: BoardStoreShape): Effect.Effect<BoardSummary, InternalError> =>
  store.snapshotMeta === undefined ? store.snapshot() : store.snapshotMeta();

export class BoardStore extends Context.Service<BoardStore, BoardStoreShape>()("draugh/ports/board-store/BoardStore") {}
