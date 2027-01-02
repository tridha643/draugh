import { Option, Schema } from "effect";
import type { HexRequest } from "./hex.ts";
import type { SubmitFeedbackView } from "./mark-views.ts";
import type { Caller, DeskApiHandlers } from "./api.ts";
import type { AssetContent, AssetUpload, AssetView } from "./assets.ts";
import { Palette, type BoardSummary } from "./board.ts";
import type { CardId, InstanceId } from "./board-ids.ts";
import type { CardKind } from "./card-meta.ts";
import { DEFAULT_BOARD_SLUG, DEFAULT_PROJECT_SLUG } from "./identifiers.ts";
import { decodeFeedCursor, encodeFeedCursor, type FeedCursor } from "./projection.ts";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const MAX_NAME_CHARS = 80;

export const ProjectId = Schema.String.pipe(Schema.check(Schema.isPattern(SLUG_RE)), Schema.brand("ProjectId"));
export type ProjectId = typeof ProjectId.Type;

export const BoardId = Schema.String.pipe(Schema.check(Schema.isPattern(SLUG_RE)), Schema.brand("BoardId"));
export type BoardId = typeof BoardId.Type;

export const DEFAULT_PROJECT_ID: ProjectId = Schema.decodeSync(ProjectId)(DEFAULT_PROJECT_SLUG);
export const DEFAULT_BOARD_ID: BoardId = Schema.decodeSync(BoardId)(DEFAULT_BOARD_SLUG);

export const parseProjectId = (raw: string): ProjectId | null =>
  Option.getOrNull(Schema.decodeUnknownOption(ProjectId)(raw));

export const parseBoardId = (raw: string): BoardId | null => Option.getOrNull(Schema.decodeUnknownOption(BoardId)(raw));

const Name = Schema.String.pipe(Schema.check(Schema.isTrimmed(), Schema.isBetweenLength(1, MAX_NAME_CHARS)));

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

export const WorkspaceRegistry = Schema.Struct({
  projects: Schema.Array(ProjectRecord),
  boards: Schema.Array(BoardRecord),
  palette: Schema.optionalKey(Palette),
});
export type WorkspaceRegistry = typeof WorkspaceRegistry.Type;

export interface BoardSummaryView {
  readonly generation?: string;
  readonly id: BoardId;
  readonly projectId: ProjectId;
  readonly name: string;
  readonly url?: string;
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

export const CreateProjectRequest = Schema.Struct({ name: Name, id: Schema.optionalKey(ProjectId) });
type CreateProjectRequest = typeof CreateProjectRequest.Type;

export const UpdateProjectRequest = Schema.Struct({ name: Name });
type UpdateProjectRequest = typeof UpdateProjectRequest.Type;

export const CreateBoardRequest = Schema.Struct({
  projectId: ProjectId,
  name: Name,
  id: Schema.optionalKey(BoardId),
});
type CreateBoardRequest = typeof CreateBoardRequest.Type;

export const UpdateBoardRequest = Schema.Struct({
  name: Schema.optionalKey(Name),
  projectId: Schema.optionalKey(ProjectId),
  settled: Schema.optionalKey(Schema.Boolean),
});
type UpdateBoardRequest = typeof UpdateBoardRequest.Type;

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

export const boardSummaryView = (board: BoardRecord, state: BoardSummary, origin?: string): BoardSummaryView => ({
  ...(board.generation === undefined ? {} : { generation: board.generation }),
  id: board.id,
  projectId: board.projectId,
  name: board.name,
  ...(origin === undefined ? {} : { url: `${origin}/?board=${board.id}` }),
  settled: board.settled,
  settledAt: board.settledAt,
  cardCount: state.cards.length,
  openMarks: state.marks.filter((mark) => mark.status === "open").length,
  updatedAt: board.updatedAt,
});

const FEED_LIMIT_BOUNDS = { minimum: 1, maximum: 100 } as const;
const DEFAULT_FEED_LIMIT = 30;

export const FeedQuery = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween(FEED_LIMIT_BOUNDS)))),
  cursor: Schema.optionalKey(Schema.String),
});
export type FeedQuery = typeof FeedQuery.Type;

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

// why: a null `seq` starts from now, and `claims` takes the Board over from another session.
export interface ReviewListener {
  readonly receiver: string;
  readonly seq: number | null;
  readonly claims: boolean;
}

// why: the receiver reads from `seq`. For any other session, `seq` is the last one handed over. No review is past `head`.
export interface ReviewTurn {
  readonly isReceiver: boolean;
  readonly seq: number | null;
  readonly head?: number;
}

export interface WorkspaceHandlers {
  readonly main: DeskApiHandlers;
  readonly board: (id: BoardId) => Promise<DeskApiHandlers & { readonly boardGeneration: string | undefined }>;
  readonly view: (caller: Caller) => Promise<WorkspaceView>;
  readonly feed: (query: FeedQuery, caller: Caller) => Promise<FeedView>;
  readonly createProject: (req: CreateProjectRequest, caller: Caller) => Promise<ProjectRecord>;
  readonly updateProject: (id: ProjectId, req: UpdateProjectRequest, caller: Caller) => Promise<ProjectRecord>;
  readonly deleteProject: (id: ProjectId, caller: Caller) => Promise<DeletedView>;
  readonly createBoard: (req: CreateBoardRequest, caller: Caller) => Promise<BoardSummaryView>;
  readonly updateBoard: (id: BoardId, req: UpdateBoardRequest, caller: Caller) => Promise<BoardSummaryView>;
  readonly deleteBoard: (id: BoardId, caller: Caller) => Promise<DeletedView>;
  readonly connectThread: (id: BoardId, url: string, caller: Caller) => Promise<void>;
  readonly listenForReviews: (id: BoardId, listener: ReviewListener) => Promise<ReviewTurn>;
  readonly handOverReviews: (id: BoardId, receiver: string, seq: number) => Promise<boolean>;
  readonly disconnectThread: (id: BoardId, url: string, caller: Caller) => Promise<void>;
  readonly deliverReviews: () => Promise<void>;
  readonly dropWebhooks: (instance: InstanceId) => Promise<void>;
  readonly submitHex: (id: BoardId, req: HexRequest, caller: Caller) => Promise<SubmitFeedbackView>;
  readonly uploadAsset: (upload: AssetUpload, caller: Caller) => Promise<AssetView>;
  readonly readAsset: (name: string) => Promise<Uint8Array | null>;
  readonly openAsset: (name: string) => Promise<AssetContent | null>;
}
