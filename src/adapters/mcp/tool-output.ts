import { callerIdentity } from "../auth/grant.ts";
import {
  FocusBounds,
  type CanvasShot,
  type CardRevision,
  type DeskApiHandlers,
  type WebhookView,
} from "../../domain/api.ts";
import type { CardLayout } from "../../domain/card-layout.ts";
import type { AssetView } from "../../domain/assets.ts";
import { CardId, MarkId } from "../../domain/board-ids.ts";
import type { Reservation, ReserveView } from "../../domain/reservations.ts";
import type { TraceSyncView, TraceView } from "../../domain/trace.ts";
import type { AnnotationView, AnnotationsView } from "../../domain/annotation-views.ts";
import type {
  BoardListView,
  BoardRestoreView,
  BoardSnapshotSummary,
  CanvasMutationView,
  CanvasView,
  CardDetailView,
  CardWriteView,
  EdgesView,
  FocusView,
  PenView,
} from "../../domain/views.ts";
import type { MarkSummaryView } from "../../domain/mark-views.ts";
import {
  BoardId,
  type BoardSummaryView,
  type FeedView,
  type ProjectRecord,
  type WorkspaceView,
} from "../../domain/workspace.ts";

export class ToolError extends Error {}

type DesignGuideDoc = Awaited<ReturnType<DeskApiHandlers["designGuide"]>>;
type CreateInstancesResponse = Awaited<ReturnType<DeskApiHandlers["createInstances"]>>;
type MarkPage = Awaited<ReturnType<DeskApiHandlers["listMarks"]>>;
type AckMarkResponse = NonNullable<Awaited<ReturnType<DeskApiHandlers["ackMark"]>>>;
type DeleteCardResponse = Awaited<ReturnType<DeskApiHandlers["deleteCard"]>>;
type PaletteView = Awaited<ReturnType<DeskApiHandlers["setPalette"]>>;
type WebhookDeleteResponse = Awaited<ReturnType<DeskApiHandlers["deleteWebhook"]>>;

interface BoardHistoryResult {
  readonly snapshots: ReadonlyArray<BoardSnapshotSummary>;
}

interface CardHistoryResult {
  readonly id: CardId;
  readonly revisions: ReadonlyArray<CardRevision>;
}

export interface MarkCropsResult {
  readonly crops: ReadonlyArray<MarkCropResult | { readonly id: MarkId; readonly error: string }>;
}

export interface MarkCropResult {
  readonly id: MarkId;
  readonly mimeType: "image/png";
  readonly bytes: number;
  readonly cropUrl: string;
  readonly mark: MarkSummaryView | null;
  readonly currentCardRev: number | null;
}

interface ReviewsResult {
  readonly reviews: ReadonlyArray<string>;
  readonly cursors: Readonly<Record<string, string>>;
}

type StructuredResult =
  | NonNullable<Awaited<ReturnType<DeskApiHandlers["getMarkdownBlocks"]>>>
  | ReviewsResult
  | { readonly boardId: BoardId; readonly connected: boolean }
  | ReturnType<typeof callerIdentity>
  | DesignGuideDoc
  | CardWriteView
  | (BoardListView & { readonly boardId?: BoardId; readonly reservations?: ReadonlyArray<Reservation> })
  | (CardDetailView & { readonly reservation?: Reservation })
  | ReserveView
  | CardHistoryResult
  | CreateInstancesResponse
  | MarkPage
  | (Omit<CardLayout, "png"> & { readonly boardId: BoardId })
  | CanvasShotResult
  | MarkCropResult
  | MarkCropsResult
  | MarkSummaryView
  | AckMarkResponse
  | EdgesView
  | CanvasView
  | CanvasMutationView
  | AnnotationView
  | AnnotationsView
  | FocusView
  | PenView
  | WorkspaceView
  | ProjectRecord
  | BoardSummaryView
  | AssetView
  | DeleteCardResponse
  | FeedView
  | BoardHistoryResult
  | BoardRestoreView
  | TraceView
  | TraceSyncView
  | PaletteView
  | WebhookView
  | WebhookDeleteResponse;

export interface ToolImage {
  readonly data: string;
  readonly mimeType: "image/png";
}

export type ContentBlock = { readonly type: "text"; readonly text: string } | ({ readonly type: "image" } & ToolImage);

export interface ToolOutput {
  readonly text: string;
  readonly structured: StructuredResult;
  readonly image?: ToolImage;
  readonly blocks?: ReadonlyArray<ContentBlock>;
}

export const jsonResult = (value: StructuredResult): ToolOutput => ({ text: JSON.stringify(value), structured: value });

export const requireFound = <A>(value: A | null, message: string): A => {
  if (value === null) throw new ToolError(message);
  return value;
};

export const cardNotFound = (id: CardId): string => `Card ${id} not found. Call board_snapshot to list valid card ids.`;
export const markNotFound = (id: MarkId): string => `Mark ${id} not found. Call list_marks to list valid mark ids.`;

interface CanvasShotResult extends Omit<CanvasShot, "png"> {
  readonly bounds: typeof FocusBounds.Type;
  readonly pixelToWorld: string;
}
