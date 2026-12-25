import { Effect } from "effect";
import type { Caller } from "../domain/api.ts";
import type { BoardSummary, Palette } from "../domain/board.ts";
import {
  DEFAULT_BOARD_ID,
  boardSummaryView,
  recentFeed,
  type BoardRecord,
  type FeedQuery,
  type FeedView,
  type WorkspaceRegistry,
  type WorkspaceView,
} from "../domain/workspace.ts";
import { decodeFeedCursor } from "../domain/projection.ts";
import { NotFoundError, type InternalError } from "../ports/errors.ts";
import { requireScope } from "./feedback.ts";
import { invalidEdit } from "./workspace-registry.ts";

const sameBoardStates = (
  a: ReadonlyArray<BoardSummary>,
  b: ReadonlyArray<{ readonly board: BoardRecord; readonly state: BoardSummary }>,
): boolean => a.length === b.length && a.every((state, idx) => b[idx]?.state === state);

const MAX_FEED_LIMIT_CACHE = 16;

interface WorkspaceViewDeps {
  readonly readRegistry: () => WorkspaceRegistry;
  readonly readBoards: (
    records: ReadonlyArray<BoardRecord>,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly board: BoardRecord; readonly state: BoardSummary }>,
    NotFoundError | InternalError
  >;
  readonly currentPalette: () => Effect.Effect<Palette, InternalError>;
  readonly boardOrigin: string | undefined;
}

export const makeWorkspaceViews = ({ readRegistry, readBoards, currentPalette, boardOrigin }: WorkspaceViewDeps) => {
  let cachedWorkspace: {
    readonly registry: WorkspaceRegistry;
    readonly palette: Palette;
    readonly states: ReadonlyArray<BoardSummary>;
    readonly view: WorkspaceView;
  } | null = null;
  let cachedFeed: {
    readonly registry: WorkspaceRegistry;
    readonly states: ReadonlyArray<BoardSummary>;
    readonly byLimit: Map<number, FeedView>;
  } | null = null;

  const view = Effect.fn(function* (caller: Caller) {
    yield* requireScope(caller, "read");
    const current = readRegistry();
    const found = yield* readBoards(current.boards);
    const palette =
      current.palette ??
      found.find(({ board }) => board.id === DEFAULT_BOARD_ID)?.state.palette ??
      (yield* currentPalette());
    if (
      cachedWorkspace !== null &&
      cachedWorkspace.registry === current &&
      cachedWorkspace.palette === palette &&
      sameBoardStates(cachedWorkspace.states, found)
    ) {
      return cachedWorkspace.view;
    }
    const next: WorkspaceView = {
      projects: current.projects,
      boards: found.map(({ board, state }) => boardSummaryView(board, state, boardOrigin)),
      palette,
    };
    cachedWorkspace = { registry: current, palette, states: found.map(({ state }) => state), view: next };
    return next;
  });

  const cachedDefaultFeed = (
    current: WorkspaceRegistry,
    found: ReadonlyArray<{ readonly board: BoardRecord; readonly state: BoardSummary }>,
    query: FeedQuery,
  ): FeedView => {
    const limit = query.limit ?? -1;
    if (cachedFeed !== null && cachedFeed.registry === current && sameBoardStates(cachedFeed.states, found)) {
      const hit = cachedFeed.byLimit.get(limit);
      if (hit !== undefined) return hit;
      const computed = recentFeed(found, query);
      if (cachedFeed.byLimit.size !== MAX_FEED_LIMIT_CACHE) cachedFeed.byLimit.set(limit, computed);
      return computed;
    }
    const computed = recentFeed(found, query);
    cachedFeed = {
      registry: current,
      states: found.map(({ state }) => state),
      byLimit: new Map([[limit, computed]]),
    };
    return computed;
  };

  const feed = Effect.fn(function* (query: FeedQuery, caller: Caller) {
    yield* requireScope(caller, "read");
    if (query.cursor !== undefined && query.cursor !== "" && decodeFeedCursor(query.cursor) === null) {
      return yield* invalidEdit("invalid pagination cursor");
    }
    const current = readRegistry();
    const found = yield* readBoards(current.boards.filter((board) => !board.settled));
    return query.cursor === undefined ? cachedDefaultFeed(current, found, query) : recentFeed(found, query);
  });

  return { view, feed };
};
