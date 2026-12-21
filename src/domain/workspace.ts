import { Option, Schema } from "effect";
import type { Caller, DeskApiHandlers } from "./api.ts";
import type { AssetContent, AssetUpload, AssetView } from "./assets.ts";
import { Palette, type BoardSummary, type CardId, type CardKind, type InstanceId } from "./board.ts";
import { decodeFeedCursor, encodeFeedCursor, type FeedCursor } from "./projection.ts";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_NAME_CHARS = 80;

export const ProjectId = Schema.String.pipe(Schema.check(Schema.isPattern(SLUG_RE)), Schema.brand("ProjectId"));
export type ProjectId = typeof ProjectId.Type;

export const BoardId = Schema.String.pipe(Schema.check(Schema.isPattern(SLUG_RE)), Schema.brand("BoardId"));
export type BoardId = typeof BoardId.Type;

export const DEFAULT_PROJECT_ID: ProjectId = Schema.decodeSync(ProjectId)("default");
/** The main board uses the workspace directory as its database key source, including for legacy imports. */
export const DEFAULT_BOARD_ID: BoardId = Schema.decodeSync(BoardId)("main");

export const parseProjectId = (raw: string): ProjectId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(ProjectId)(raw));

export const parseBoardId = (raw: string): BoardId | null => Option.getOrNull(Schema.decodeUnknownOption(BoardId)(raw));

const Name = Schema.String.pipe(Schema.check(Schema.isTrimmed(), Schema.isLengthBetween(1, MAX_NAME_CHARS)));

const ProjectRecord = Schema.Struct({ id: ProjectId, name: Schema.String, createdAt: Schema.String });
export type ProjectRecord = typeof ProjectRecord.Type;

const BoardRecord = Schema.Struct({
  generation: Schema.optionalKey(Schema.String),
  id: BoardId,
  projectId: ProjectId,
  name: Schema.String,
  settled: Schema.Boolean,
  settledAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type BoardRecord = typeof BoardRecord.Type;

/** Workspace registry with every project, board, and the persisted workspace palette. */
export const WorkspaceRegistry = Schema.Struct({
  projects: Schema.Array(ProjectRecord),
  boards: Schema.Array(BoardRecord),
  /** Last palette chosen by a human; absent in registries written before workspace-wide palette sync. */
  palette: Schema.optionalKey(Palette),
});
export type WorkspaceRegistry = typeof WorkspaceRegistry.Type;

export interface BoardSummaryView {
  readonly generation?: string;
  readonly id: BoardId;
  readonly projectId: ProjectId;
  readonly name: string;
  readonly settled: boolean;
  readonly settledAt: string | null;
  readonly cardCount: number;
  readonly openMarks: number;
  readonly updatedAt: string;
}

export interface WorkspaceView {
  readonly projects: ReadonlyArray<ProjectRecord>;
  readonly boards: ReadonlyArray<BoardSummaryView>;
  readonly palette: Palette;
}

/** `POST /v1/projects` / `create_project`. */
export const CreateProjectRequest = Schema.Struct({ name: Name, id: Schema.optionalKey(ProjectId) });
type CreateProjectRequest = typeof CreateProjectRequest.Type;

/** `PATCH /v1/projects/:id`. */
export const UpdateProjectRequest = Schema.Struct({ name: Name });
type UpdateProjectRequest = typeof UpdateProjectRequest.Type;

/** `POST /v1/boards` / `create_board`. */
export const CreateBoardRequest = Schema.Struct({
  projectId: ProjectId,
  name: Name,
  id: Schema.optionalKey(BoardId),
});
type CreateBoardRequest = typeof CreateBoardRequest.Type;

/** `PATCH /v1/boards/:id` / `settle_board`: rename, move to another project, settle (`true`) or reopen (`false`). */
export const UpdateBoardRequest = Schema.Struct({
  name: Schema.optionalKey(Name),
  projectId: Schema.optionalKey(ProjectId),
  settled: Schema.optionalKey(Schema.Boolean),
});
export type UpdateBoardRequest = typeof UpdateBoardRequest.Type;

export const seedRegistry = (now: string): WorkspaceRegistry => ({
  projects: [{ id: DEFAULT_PROJECT_ID, name: "Default", createdAt: now }],
  boards: [
    {
      id: DEFAULT_BOARD_ID,
      projectId: DEFAULT_PROJECT_ID,
      name: "Main",
      settled: false,
      settledAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ],
});

const MAX_SLUG_STEM = 48;

/** A free slug derived from `name`: lowercase words joined by '-', suffixed `-2`, `-3`, ... when taken. */
const slugFor = (name: string, fallback: string, taken: ReadonlySet<string>): string => {
  const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const stem = words.join("-").slice(0, MAX_SLUG_STEM).replace(/-+$/, "") || fallback;
  let slug = stem;
  for (let n = 2; taken.has(slug); n += 1) slug = `${stem}-${n}`;
  return slug;
};

export const newProjectId = (name: string, taken: ReadonlySet<string>): ProjectId =>
  Schema.decodeSync(ProjectId)(slugFor(name, "project", taken));

export const newBoardId = (name: string, taken: ReadonlySet<string>): BoardId =>
  Schema.decodeSync(BoardId)(slugFor(name, "board", taken));

export const applyBoardPatch = (board: BoardRecord, patch: UpdateBoardRequest, now: string): BoardRecord => {
  const settle = patch.settled === undefined || patch.settled === board.settled ? {} : settleFields(patch.settled, now);
  return {
    ...board,
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.projectId === undefined ? {} : { projectId: patch.projectId }),
    ...settle,
    updatedAt: now,
  };
};

const settleFields = (settled: boolean, now: string) => ({ settled, settledAt: settled ? now : null });

export const boardSummaryView = (board: BoardRecord, state: BoardSummary): BoardSummaryView => ({
  ...(board.generation === undefined ? {} : { generation: board.generation }),
  id: board.id,
  projectId: board.projectId,
  name: board.name,
  settled: board.settled,
  settledAt: board.settledAt,
  cardCount: state.cards.length,
  openMarks: state.marks.filter((mark) => mark.status === "open").length,
  updatedAt: board.updatedAt,
});

const FEED_LIMIT_BOUNDS = { minimum: 1, maximum: 100 } as const;
const DEFAULT_FEED_LIMIT = 30;

/** `GET /v1/feed`: newest cards across every active board (default 30, max 100); optional keyset `cursor`. */
export const FeedQuery = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween(FEED_LIMIT_BOUNDS)))),
  cursor: Schema.optionalKey(Schema.String),
});
export type FeedQuery = typeof FeedQuery.Type;

/** One recently written card and the board it lives on. */
export interface FeedItem {
  readonly boardId: BoardId;
  readonly boardName: string;
  readonly projectId: ProjectId;
  readonly cardId: CardId;
  readonly title: string;
  readonly kind: CardKind;
  readonly author: InstanceId;
  readonly updatedAt: string;
}

export interface FeedView {
  readonly items: ReadonlyArray<FeedItem>;
  readonly nextCursor?: string | null;
}

/** A board and its current state, as the feed reads them. */
export interface FeedSource {
  readonly board: BoardRecord;
  readonly state: BoardSummary;
}

const compareFeedKey = (a: FeedCursor, b: FeedCursor): number =>
  b.updatedAt.localeCompare(a.updatedAt) || a.boardId.localeCompare(b.boardId) || a.cardId.localeCompare(b.cardId);

const isAfterFeedCursor = (item: FeedItem, cursor: FeedCursor): boolean => compareFeedKey(cursor, item) < 0;

const feedItemsOf = (sources: ReadonlyArray<FeedSource>): Array<FeedItem> =>
  sources.flatMap(({ board, state }) =>
    state.cards.map((card) => ({
      boardId: board.id,
      boardName: board.name,
      projectId: board.projectId,
      cardId: card.id,
      title: card.title,
      kind: card.kind,
      author: card.author,
      updatedAt: card.updatedAt,
    })),
  );

/** Cards from every source board, newest `updatedAt` first, capped at `limit` (default 30). */
export const recentFeed = (sources: ReadonlyArray<FeedSource>, query: FeedQuery): FeedView => {
  const limit = query.limit ?? DEFAULT_FEED_LIMIT;
  if (query.cursor === undefined) {
    return {
      items: feedItemsOf(sources)
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit),
    };
  }
  const decoded = decodeFeedCursor(query.cursor);
  const sorted = feedItemsOf(sources).toSorted(compareFeedKey);
  const filtered = decoded === null ? sorted : sorted.filter((item) => isAfterFeedCursor(item, decoded));
  const page = filtered.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = filtered.length > limit && last !== undefined ? encodeFeedCursor(last) : null;
  return { items: page, nextCursor };
};

interface DeletedView {
  readonly deleted: true;
}

/** Projects and boards over per-board `DeskApiHandlers`. */
export interface WorkspaceHandlers {
  readonly main: DeskApiHandlers;
  /** Rejects with `NotFoundError` for a board the registry does not list. */
  readonly board: (id: BoardId) => Promise<DeskApiHandlers & { readonly boardGeneration: string | undefined }>;
  readonly view: (caller: Caller) => Promise<WorkspaceView>;
  /** Newest cards across every active board. */
  readonly feed: (query: FeedQuery, caller: Caller) => Promise<FeedView>;
  readonly createProject: (req: CreateProjectRequest, caller: Caller) => Promise<ProjectRecord>;
  readonly updateProject: (id: ProjectId, req: UpdateProjectRequest, caller: Caller) => Promise<ProjectRecord>;
  /** Human-only; also deletes the project's boards. */
  readonly deleteProject: (id: ProjectId, caller: Caller) => Promise<DeletedView>;
  readonly createBoard: (req: CreateBoardRequest, caller: Caller) => Promise<BoardSummaryView>;
  readonly updateBoard: (id: BoardId, req: UpdateBoardRequest, caller: Caller) => Promise<BoardSummaryView>;
  /** Human-only. */
  readonly deleteBoard: (id: BoardId, caller: Caller) => Promise<DeletedView>;
  /** Deletes a revoked agent's webhooks on every board. */
  readonly dropWebhooks: (instance: InstanceId) => Promise<void>;
  /** Workspace-wide, content-addressed; evicts unreferenced assets to stay within the asset budget. */
  readonly uploadAsset: (upload: AssetUpload, caller: Caller) => Promise<AssetView>;
  /** `/a/:id` bytes by `<id>.<ext>` name, bumping the asset's LRU clock; `null` when absent. */
  readonly readAsset: (name: string) => Promise<Uint8Array | null>;
  /** Streamable `/a/:id` descriptor by `<id>.<ext>` name; `null` when absent. */
  readonly openAsset: (name: string) => Promise<AssetContent | null>;
}
