import { Context, Effect, Exit, PubSub, Random, Scope, Semaphore, Stream, Struct } from "effect";
import type { Caller, DeskApiHandlers, DeskEvent } from "../domain/api.ts";
import type { BoardState, BoardSummary, Palette } from "../domain/board.ts";
import {
  DEFAULT_BOARD_ID,
  DEFAULT_PROJECT_ID,
  applyBoardPatch,
  boardSummaryView,
  newBoardId,
  newProjectId,
  recentFeed,
  type BoardId,
  type BoardRecord,
  type FeedQuery,
  type FeedView,
  type ProjectId,
  type ProjectRecord,
  type WorkspaceHandlers,
  type WorkspaceRegistry,
  type WorkspaceView,
} from "../domain/workspace.ts";
import { DEFAULT_ASSET_BUDGET_BYTES } from "../domain/limits.ts";
import { decodeFeedCursor } from "../domain/projection.ts";
import { AssetStore } from "../ports/assets.ts";
import { BadRequestError, ConflictError, NotFoundError, type InternalError } from "../ports/errors.ts";
import { EventBus, type EventBusShape } from "../ports/events.ts";
import { BoardStore, readBoardMeta, type BoardStoreShape } from "../ports/board-store.ts";
import { WorkspaceStore, type BoardPorts, type BoardVersion } from "../ports/workspace.ts";
import { openAsset, readAsset, uploadAsset } from "./assets.ts";
import { nowIso, requireHuman, requireScope } from "./feedback.ts";
import { makeDeskApiHandlers, type DeskApiHandlerOptions, type DeskPorts } from "./handlers.ts";

/** Board events that change a board's counts in `GET /v1/workspace`, and the reviews that channels wait for. */
const SIGNAL_EVENTS: ReadonlySet<DeskEvent["type"]> = new Set([
  "card.written",
  "card.deleted",
  "mark.created",
  "mark.resolved",
  "review.submitted",
  "board.restored",
]);

interface OpenBoard {
  readonly handlers: DeskApiHandlers & { readonly boardGeneration: string | undefined };
  readonly store: BoardStoreShape;
  readonly bus: EventBusShape;
  /** `null` for board `main`, whose store and bus belong to the runtime. */
  readonly scope: Scope.Closeable | null;
}

/** Who changed the workspace and, for board activity, which board and whether a human or an agent did it. */
type WorkspaceSignal = Pick<DeskEvent, "instance" | "authorKind" | "boardId" | "marksOnly">;

/** Ephemeral and board-independent: `seq: 0` keeps it out of every board's SSE `id:` cursor. */
const workspaceEvent = (signal: WorkspaceSignal, at: string): DeskEvent => ({
  ...signal,
  seq: 0,
  type: "workspace.updated",
  at,
  cardId: null,
  markId: null,
});

const publishSignal = (signals: PubSub.PubSub<DeskEvent>, signal: WorkspaceSignal): Effect.Effect<void> =>
  Effect.flatMap(nowIso, (at) => PubSub.publish(signals, workspaceEvent(signal, at))).pipe(Effect.asVoid);

/** Live-feed tap for hosts with their own transport (for example a hibernatable WebSocket Durable Object). */
export type BoardEventTap = (event: DeskEvent, boardId: BoardId) => void;

export interface WorkspaceHandlerOptions extends DeskApiHandlerOptions {
  /** Workspace-wide asset byte budget; defaults to `DEFAULT_ASSET_BUDGET_BYTES`. */
  readonly assetBudgetBytes?: number;
  /** Sees every published board event after it is logged; a throwing tap never fails the write. */
  readonly onEvent?: BoardEventTap;
}

const tapEvent = (tap: BoardEventTap | undefined, event: DeskEvent, boardId: BoardId): Effect.Effect<void> =>
  tap === undefined ? Effect.void : Effect.ignore(Effect.try(() => tap(event, boardId)));

/** The board's own bus, plus `workspace.updated` on its stream and after every signal event. */
const linkBus = (
  bus: EventBusShape,
  signals: PubSub.PubSub<DeskEvent>,
  boardId: BoardId,
  tap: (event: DeskEvent) => Effect.Effect<void>,
): EventBusShape => ({
  ...bus,
  publish: (event, status) =>
    Effect.andThen(
      Effect.tap(bus.publish(event, status), () => tap(event)),
      SIGNAL_EVENTS.has(event.type)
        ? publishSignal(signals, {
            ...Struct.pick(event, ["instance", "authorKind"]),
            boardId,
            marksOnly: event.type.startsWith("mark.") || event.type === "review.submitted",
          })
        : Effect.void,
    ),
  subscribe: (since, exclude) =>
    Stream.merge(bus.subscribe(since, exclude), Stream.fromPubSub(signals), { haltStrategy: "left" }),
});

const notFound = (what: string) =>
  new NotFoundError({ message: `${what} not found. Call list_projects for valid ids.` });
const conflict = (what: string) => new ConflictError({ message: `${what} already exists`, currentBaseVersion: null });
const badRequest = (message: string) => new BadRequestError({ message, issues: [] });

const findIn = <A extends { readonly id: string }>(items: ReadonlyArray<A>, id: string, what: string) => {
  const found = items.find((item) => item.id === id);
  return found === undefined ? Effect.fail(notFound(what)) : Effect.succeed(found);
};

const replaceIn = <A extends { readonly id: string }>(items: ReadonlyArray<A>, next: A): ReadonlyArray<A> =>
  items.map((item) => (item.id === next.id ? next : item));

const idsOf = (items: ReadonlyArray<{ readonly id: string }>): ReadonlySet<string> =>
  new Set(items.map((item) => item.id));

interface CachedBoardState {
  readonly seq: number;
  readonly head: string | null;
  readonly state: BoardSummary;
}

const sameBoardStates = (
  a: ReadonlyArray<BoardSummary>,
  b: ReadonlyArray<{ readonly board: BoardRecord; readonly state: BoardSummary }>,
): boolean => a.length === b.length && a.every((state, idx) => b[idx]?.state === state);

const MAX_FEED_LIMIT_CACHE = 16;

/** Preserves board snapshot object identity across repeated reads so downstream WeakMap caches stay warm. */
const makePaletteOverride = <S extends BoardSummary>() => {
  const cache = new WeakMap<S, { readonly palette: Palette; readonly state: S }>();
  return (state: S, palette: Palette | undefined): S => {
    if (palette === undefined || state.palette === palette) return state;
    const cached = cache.get(state);
    if (cached?.palette === palette) return cached.state;
    const next: S = { ...state, palette };
    cache.set(state, { palette, state: next });
    return next;
  };
};

/**
 * Binds one `DeskApiHandlers` per board over the shared ports. Board `main` keeps the runtime's store and bus;
 * every other board opens its own on first use and closes when deleted or when the caller's scope closes.
 */
export const makeWorkspaceHandlers = (
  opts: WorkspaceHandlerOptions,
): Effect.Effect<WorkspaceHandlers, InternalError, DeskPorts | WorkspaceStore | AssetStore | Scope.Scope> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<DeskPorts | WorkspaceStore | AssetStore>();
    const storage = Context.get(context, WorkspaceStore);
    const signals = yield* PubSub.sliding<DeskEvent>(256);
    const root = yield* Scope.Scope;
    const lock = yield* Semaphore.make(1);
    const assetLock = yield* Semaphore.make(1);
    const boards = new Map<BoardId, OpenBoard>();
    const boardStates = new Map<BoardId, CachedBoardState>();
    const overrideStatePalette = makePaletteOverride<BoardState>();
    const overrideMetaPalette = makePaletteOverride<BoardSummary>();
    let registry: WorkspaceRegistry = yield* storage.read();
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

    const persist = Effect.fn(function* <A, E>(
      change: (latest: WorkspaceRegistry) => Effect.Effect<readonly [WorkspaceRegistry, A], E>,
      caller: Caller,
    ) {
      const [saved, result] = yield* storage.update(change);
      registry = saved;
      yield* publishSignal(signals, { instance: caller.instance });
      return result;
    });

    const runPromise = Effect.runPromiseWith(context);
    const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => runPromise(lock.withPermits(1)(effect));
    const runAsset = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => runPromise(assetLock.withPermits(1)(effect));

    const bind = (
      id: BoardId,
      ports: BoardPorts,
      scope: Scope.Closeable | null,
      generation?: string,
    ): Effect.Effect<OpenBoard> => {
      const { snapshotMeta } = ports.store;
      const store: BoardStoreShape = {
        ...ports.store,
        snapshot: () => Effect.map(ports.store.snapshot(), (state) => overrideStatePalette(state, registry.palette)),
        ...(snapshotMeta === undefined
          ? {}
          : {
              snapshotMeta: () => Effect.map(snapshotMeta(), (meta) => overrideMetaPalette(meta, registry.palette)),
            }),
      };
      const boardContext = Context.add(
        Context.add(context, BoardStore, store),
        EventBus,
        linkBus(ports.bus, signals, id, (event) => tapEvent(opts.onEvent, event, id)),
      );
      return Effect.map(Effect.provideContext(makeDeskApiHandlers(opts), boardContext), (handlers) => ({
        handlers: {
          ...handlers,
          boardGeneration: generation,
          setPalette: async (req, caller) => {
            const out = await handlers.setPalette(req, caller);
            await run(
              persist((latest) => Effect.succeed([{ ...latest, palette: req.palette }, null] as const), caller),
            );
            return out;
          },
        },
        store: ports.store,
        bus: ports.bus,
        scope,
      }));
    };

    const main = yield* bind(
      DEFAULT_BOARD_ID,
      { store: Context.get(context, BoardStore), bus: Context.get(context, EventBus) },
      null,
    );
    boards.set(DEFAULT_BOARD_ID, main);

    const currentPalette = (): Effect.Effect<Palette, InternalError> =>
      registry.palette !== undefined
        ? Effect.succeed(registry.palette)
        : Effect.map(readBoardMeta(main.store), (state) => state.palette);

    const ensureOpen = Effect.fn(function* (id: BoardId) {
      const cached = boards.get(id);
      if (cached !== undefined) return cached;
      const record = yield* findIn(registry.boards, id, `Board ${id}`);
      const scope = yield* Scope.fork(root);
      const palette = yield* currentPalette();
      const ports = yield* storage.openBoard(id, palette).pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      );
      const open = yield* bind(id, ports, scope, record.generation ?? record.createdAt);
      boards.set(id, open);
      return open;
    });

    /** Fast lock-free map lookup for already-open boards; acquires the registry lock only on cold open. */
    const openOrFetch = (id: BoardId): Effect.Effect<OpenBoard, NotFoundError | InternalError> =>
      Effect.suspend(() => {
        const open = boards.get(id);
        return open !== undefined ? Effect.succeed(open) : lock.withPermits(1)(ensureOpen(id));
      });

    const closeBoard = (id: BoardId): Effect.Effect<void> =>
      Effect.suspend(() => {
        const scope = boards.get(id)?.scope ?? null;
        boards.delete(id);
        boardStates.delete(id);
        return scope === null ? Effect.void : Scope.close(scope, Exit.void);
      });

    const summary = (record: BoardRecord) =>
      Effect.flatMap(ensureOpen(record.id), (open) =>
        Effect.map(readBoardMeta(open.store), (state) => boardSummaryView(record, state)),
      );

    const ignoreDeleted = <A>(
      boardId: BoardId,
      effect: Effect.Effect<ReadonlyArray<A>, NotFoundError | InternalError>,
    ) =>
      effect.pipe(
        Effect.catchIf(
          () => registry.boards.every(({ id }) => id !== boardId),
          () => Effect.succeed([]),
        ),
      );

    const readOneBoard = (board: BoardRecord, expected?: BoardVersion) =>
      ignoreDeleted(
        board.id,
        openOrFetch(board.id).pipe(
          Effect.flatMap((open) => readBoardMeta(open.store)),
          Effect.map((state) => {
            const seq = expected?.seq ?? state.seq;
            const head = expected?.head ?? state.head;
            boardStates.set(board.id, { seq, head, state });
            return [{ board, state }];
          }),
        ),
      );

    const readBoardContents = (board: BoardRecord) =>
      ignoreDeleted(
        board.id,
        openOrFetch(board.id).pipe(
          Effect.flatMap((open) => open.store.snapshot()),
          Effect.map((state) => state.cards.map((card) => card.content)),
        ),
      );

    /** Leaves out boards that are deleted while the others are read; probes versions in one round trip when supported. */
    const readBoards = (records: ReadonlyArray<BoardRecord>) => {
      if (records.length === 0) return Effect.succeed([]);
      const probe = storage.boardVersions;
      if (probe === undefined) {
        return Effect.map(
          Effect.forEach(records, (board) => readOneBoard(board), { concurrency: "unbounded" }),
          (found) => found.flat(),
        );
      }
      return Effect.flatMap(probe(records.map((board) => board.id)), (versions) =>
        Effect.map(
          Effect.forEach(
            records,
            (board) => {
              const version = versions.get(board.id);
              const cached = boardStates.get(board.id);
              if (
                cached !== undefined &&
                version !== undefined &&
                cached.seq === version.seq &&
                cached.head === version.head
              ) {
                return Effect.succeed([{ board, state: cached.state }]);
              }
              return readOneBoard(board, version);
            },
            { concurrency: "unbounded" },
          ),
          (found) => found.flat(),
        ),
      );
    };

    /** Runs before the registry forgets the boards, so a failed delete can be retried and can't leave cards behind. */
    const dropBoards = (ids: ReadonlyArray<BoardId>) =>
      Effect.forEach(ids, (id) => Effect.andThen(closeBoard(id), storage.dropBoard(id)));

    const createProject = Effect.fn(function* (
      req: { readonly name: string; readonly id?: ProjectId },
      caller: Caller,
    ) {
      yield* requireScope(caller, "write");
      const add = Effect.fn(function* (latest: WorkspaceRegistry) {
        const taken = idsOf(latest.projects);
        const id = req.id ?? newProjectId(req.name, taken);
        if (taken.has(id)) return yield* conflict(`Project ${id}`);
        const project: ProjectRecord = { id, name: req.name, createdAt: yield* nowIso };
        return [{ ...latest, projects: [...latest.projects, project] }, project] as const;
      });
      return yield* persist(add, caller);
    });

    const updateProject = Effect.fn(function* (id: ProjectId, req: { readonly name: string }, caller: Caller) {
      yield* requireScope(caller, "write");
      const rename = Effect.fn(function* (latest: WorkspaceRegistry) {
        const project = { ...(yield* findIn(latest.projects, id, `Project ${id}`)), name: req.name };
        return [{ ...latest, projects: replaceIn(latest.projects, project) }, project] as const;
      });
      return yield* persist(rename, caller);
    });

    const deleteProject = Effect.fn(function* (id: ProjectId, caller: Caller) {
      yield* requireHuman(caller, "delete projects");
      if (id === DEFAULT_PROJECT_ID) return yield* badRequest("Project default cannot be deleted.");
      const remove = Effect.fn(function* (latest: WorkspaceRegistry) {
        yield* findIn(latest.projects, id, `Project ${id}`);
        const owned = latest.boards.filter((board) => board.projectId === id).map((board) => board.id);
        if (owned.includes(DEFAULT_BOARD_ID)) {
          return yield* badRequest(`Project ${id} holds board main; move it to another project first.`);
        }
        yield* dropBoards(owned);
        const projects = latest.projects.filter((project) => project.id !== id);
        return [
          { ...latest, projects, boards: latest.boards.filter((board) => board.projectId !== id) },
          null,
        ] as const;
      });
      yield* persist(remove, caller);
      return { deleted: true as const };
    });

    const createBoard = Effect.fn(function* (
      req: { readonly projectId: ProjectId; readonly name: string; readonly id?: BoardId },
      caller: Caller,
    ) {
      yield* requireScope(caller, "write");
      const add = Effect.fn(function* (latest: WorkspaceRegistry) {
        yield* findIn(latest.projects, req.projectId, `Project ${req.projectId}`);
        const taken = idsOf(latest.boards);
        const id = req.id ?? newBoardId(req.name, taken);
        if (taken.has(id)) return yield* conflict(`Board ${id}`);
        const now = yield* nowIso;
        const board: BoardRecord = {
          generation: `${now}/${yield* Random.nextInt}`,
          id,
          projectId: req.projectId,
          name: req.name,
          settled: false,
          settledAt: null,
          createdAt: now,
          updatedAt: now,
        };
        return [{ ...latest, boards: [...latest.boards, board] }, board] as const;
      });
      return yield* summary(yield* persist(add, caller));
    });

    const updateBoard = Effect.fn(function* (
      id: BoardId,
      req: Parameters<WorkspaceHandlers["updateBoard"]>[1],
      caller: Caller,
    ) {
      yield* requireScope(caller, "write");
      const patch = Effect.fn(function* (latest: WorkspaceRegistry) {
        const current = yield* findIn(latest.boards, id, `Board ${id}`);
        if (req.projectId !== undefined) yield* findIn(latest.projects, req.projectId, `Project ${req.projectId}`);
        const board = applyBoardPatch(current, req, yield* nowIso);
        return [{ ...latest, boards: replaceIn(latest.boards, board) }, board] as const;
      });
      return yield* summary(yield* persist(patch, caller));
    });

    const deleteBoard = Effect.fn(function* (id: BoardId, caller: Caller) {
      yield* requireHuman(caller, "delete boards");
      if (id === DEFAULT_BOARD_ID) return yield* badRequest("Board main cannot be deleted.");
      const remove = Effect.fn(function* (latest: WorkspaceRegistry) {
        yield* findIn(latest.boards, id, `Board ${id}`);
        yield* dropBoards([id]);
        return [{ ...latest, boards: latest.boards.filter((board) => board.id !== id) }, null] as const;
      });
      yield* persist(remove, caller);
      return { deleted: true as const };
    });

    const view = Effect.fn(function* (caller: Caller) {
      yield* requireScope(caller, "read");
      const current = registry;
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
        boards: found.map(({ board, state }) => boardSummaryView(board, state)),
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
        return yield* badRequest("invalid pagination cursor");
      }
      const current = registry;
      const found = yield* readBoards(current.boards.filter((board) => !board.settled));
      return query.cursor === undefined ? cachedDefaultFeed(current, found, query) : recentFeed(found, query);
    });

    const assetPolicy = {
      store: Context.get(context, AssetStore),
      budgetBytes: opts.assetBudgetBytes ?? DEFAULT_ASSET_BUDGET_BYTES,
      cardContents: () =>
        Effect.map(Effect.forEach(registry.boards, readBoardContents, { concurrency: "unbounded" }), (found) =>
          found.flat(),
        ),
    };

    return {
      main: main.handlers,
      board: (id) => {
        const open = boards.get(id);
        return open !== undefined
          ? Promise.resolve(open.handlers)
          : run(Effect.map(ensureOpen(id), (entry) => entry.handlers));
      },
      view: (caller) => runPromise(view(caller)),
      feed: (query, caller) => runPromise(feed(query, caller)),
      createProject: (req, caller) => run(createProject(req, caller)),
      updateProject: (id, req, caller) => run(updateProject(id, req, caller)),
      deleteProject: (id, caller) => run(deleteProject(id, caller)),
      createBoard: (req, caller) => run(createBoard(req, caller)),
      updateBoard: (id, req, caller) => run(updateBoard(id, req, caller)),
      deleteBoard: (id, caller) => run(deleteBoard(id, caller)),
      // Webhooks live in memory, so a board that isn't open has none.
      dropWebhooks: (instance) =>
        runPromise(Effect.forEach(boards.values(), ({ bus }) => bus.dropWebhooks(instance), { discard: true })),
      uploadAsset: (upload, caller) => runAsset(uploadAsset(upload, caller, assetPolicy)),
      readAsset: (name) => runPromise(readAsset(assetPolicy.store, name)),
      openAsset: (name) => runPromise(openAsset(assetPolicy.store, name)),
    } satisfies WorkspaceHandlers;
  });
