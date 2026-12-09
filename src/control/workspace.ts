import { Context, Effect, Exit, PubSub, Scope, Semaphore, Stream, Struct } from "effect";
import type { Caller, DeskApiHandlers, DeskEvent } from "../domain/api.ts";
import type { BoardState, Palette } from "../domain/board.ts";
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
  type ProjectId,
  type ProjectRecord,
  type WorkspaceHandlers,
  type WorkspaceRegistry,
} from "../domain/workspace.ts";
import { DEFAULT_ASSET_BUDGET_BYTES } from "../domain/limits.ts";
import { AssetStore } from "../ports/assets.ts";
import { BadRequestError, ConflictError, NotFoundError, type InternalError } from "../ports/errors.ts";
import { EventBus, type EventBusShape } from "../ports/events.ts";
import { GitBoardStore, type GitBoardStoreShape } from "../ports/git-store.ts";
import { WorkspaceStore, type BoardPorts } from "../ports/workspace.ts";
import { readAsset, uploadAsset } from "./assets.ts";
import { nowIso, requireHuman, requireScope } from "./feedback.ts";
import { makeDeskApiHandlers, type DeskApiHandlerOptions, type DeskPorts } from "./handlers.ts";

/** Board events that change a board's card count or open-mark count in `GET /v1/workspace`. */
const COUNT_EVENTS: ReadonlySet<DeskEvent["type"]> = new Set([
  "card.written",
  "card.deleted",
  "mark.created",
  "mark.resolved",
  "board.restored",
]);

interface OpenBoard {
  readonly handlers: DeskApiHandlers;
  readonly store: GitBoardStoreShape;
  /** `null` for board `main`, whose store and bus belong to the runtime. */
  readonly scope: Scope.Closeable | null;
}

/** Who changed the workspace and, for board activity, which board and whether a human or an agent did it. */
type WorkspaceSignal = Pick<DeskEvent, "instance" | "authorKind" | "boardId">;

/** Ephemeral and board-independent: `seq: 0` keeps it out of every board's SSE `id:` cursor. */
const workspaceEvent = (signal: WorkspaceSignal, at: string): DeskEvent => ({
  ...signal,
  seq: 0,
  type: "workspace.updated",
  at,
  cardId: null,
  markId: null,
});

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

/** The board's own bus, plus `workspace.updated` on its stream and after every count-changing event. */
const linkBus = (
  bus: EventBusShape,
  signals: PubSub.PubSub<WorkspaceSignal>,
  boardId: BoardId,
  tap: (event: DeskEvent) => Effect.Effect<void>,
): EventBusShape => ({
  ...bus,
  publish: (event) =>
    Effect.andThen(
      Effect.tap(bus.publish(event), () => tap(event)),
      COUNT_EVENTS.has(event.type)
        ? PubSub.publish(signals, { ...Struct.pick(event, ["instance", "authorKind"]), boardId })
        : Effect.void,
    ),
  subscribe: (since, exclude) =>
    Stream.merge(
      bus.subscribe(since, exclude),
      Stream.mapEffect(Stream.fromPubSub(signals), (signal) => Effect.map(nowIso, (at) => workspaceEvent(signal, at))),
      { haltStrategy: "left" },
    ),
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

interface PaletteOverride {
  readonly palette: Palette;
  readonly state: BoardState;
}

/** Preserves `BoardState` object identity across repeated snapshots so downstream WeakMap caches stay warm. */
const withPaletteOverride = (
  cache: WeakMap<BoardState, PaletteOverride>,
  state: BoardState,
  palette: Palette | undefined,
): BoardState => {
  if (palette === undefined || state.palette === palette) return state;
  const cached = cache.get(state);
  if (cached?.palette === palette) return cached.state;
  const next: BoardState = { ...state, palette };
  cache.set(state, { palette, state: next });
  return next;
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
    const signals = yield* PubSub.sliding<WorkspaceSignal>(256);
    const root = yield* Scope.Scope;
    const lock = yield* Semaphore.make(1);
    const boards = new Map<BoardId, OpenBoard>();
    const paletteOverrides = new WeakMap<BoardState, PaletteOverride>();
    let registry: WorkspaceRegistry = yield* storage.read();

    const persist = (next: WorkspaceRegistry, caller: Caller) =>
      Effect.andThen(
        Effect.tap(storage.write(next), () =>
          Effect.sync(() => {
            registry = next;
          }),
        ),
        PubSub.publish(signals, { instance: caller.instance }),
      );

    const runPromise = Effect.runPromiseWith(context);
    const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => runPromise(lock.withPermits(1)(effect));

    const bind = (id: BoardId, ports: BoardPorts, scope: Scope.Closeable | null): Effect.Effect<OpenBoard> => {
      const store: GitBoardStoreShape = {
        ...ports.store,
        snapshot: () =>
          Effect.map(ports.store.snapshot(), (state) => withPaletteOverride(paletteOverrides, state, registry.palette)),
      };
      const boardContext = Context.add(
        Context.add(context, GitBoardStore, store),
        EventBus,
        linkBus(ports.bus, signals, id, (event) => tapEvent(opts.onEvent, event, id)),
      );
      return Effect.map(Effect.provideContext(makeDeskApiHandlers(opts), boardContext), (handlers) => ({
        handlers: {
          ...handlers,
          setPalette: async (req, caller) => {
            const out = await handlers.setPalette(req, caller);
            await run(Effect.suspend(() => persist({ ...registry, palette: req.palette }, caller)));
            return out;
          },
        },
        store: ports.store,
        scope,
      }));
    };

    const main = yield* bind(
      DEFAULT_BOARD_ID,
      { store: Context.get(context, GitBoardStore), bus: Context.get(context, EventBus) },
      null,
    );
    boards.set(DEFAULT_BOARD_ID, main);

    const currentPalette = (): Effect.Effect<Palette, InternalError> =>
      registry.palette !== undefined
        ? Effect.succeed(registry.palette)
        : Effect.map(main.store.snapshot(), (state) => state.palette);

    const openBoard = Effect.fn(function* (id: BoardId) {
      const scope = yield* Scope.fork(root);
      const palette = yield* currentPalette();
      const ports = yield* storage.openBoard(id, palette).pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      );
      const open = yield* bind(id, ports, scope);
      boards.set(id, open);
      return open;
    });

    const ensureOpen = (id: BoardId): Effect.Effect<OpenBoard, NotFoundError | InternalError> =>
      Effect.suspend(() => {
        const open = boards.get(id);
        if (open !== undefined) return Effect.succeed(open);
        return Effect.andThen(findIn(registry.boards, id, `Board ${id}`), openBoard(id));
      });

    const closeBoard = (id: BoardId): Effect.Effect<void> =>
      Effect.suspend(() => {
        const scope = boards.get(id)?.scope ?? null;
        boards.delete(id);
        return scope === null ? Effect.void : Scope.close(scope, Exit.void);
      });

    const summary = (record: BoardRecord) =>
      Effect.flatMap(ensureOpen(record.id), (open) =>
        Effect.map(open.store.snapshot(), (state) => boardSummaryView(record, state)),
      );

    const dropBoards = (ids: ReadonlyArray<BoardId>) =>
      Effect.forEach(ids, (id) => Effect.andThen(closeBoard(id), storage.dropBoard(id)));

    const createProject = Effect.fn(function* (
      req: { readonly name: string; readonly id?: ProjectId },
      caller: Caller,
    ) {
      yield* requireScope(caller, "write");
      const id = req.id ?? newProjectId(req.name, idsOf(registry.projects));
      if (idsOf(registry.projects).has(id)) return yield* conflict(`Project ${id}`);
      const project: ProjectRecord = { id, name: req.name, createdAt: yield* nowIso };
      yield* persist({ ...registry, projects: [...registry.projects, project] }, caller);
      return project;
    });

    const updateProject = Effect.fn(function* (id: ProjectId, req: { readonly name: string }, caller: Caller) {
      yield* requireScope(caller, "write");
      const project = { ...(yield* findIn(registry.projects, id, `Project ${id}`)), name: req.name };
      yield* persist({ ...registry, projects: replaceIn(registry.projects, project) }, caller);
      return project;
    });

    const deleteProject = Effect.fn(function* (id: ProjectId, caller: Caller) {
      yield* requireHuman(caller, "delete projects");
      if (id === DEFAULT_PROJECT_ID) return yield* badRequest("Project default cannot be deleted.");
      yield* findIn(registry.projects, id, `Project ${id}`);
      const owned = registry.boards.filter((board) => board.projectId === id).map((board) => board.id);
      if (owned.includes(DEFAULT_BOARD_ID)) {
        return yield* badRequest(`Project ${id} holds board main; move it to another project first.`);
      }
      const projects = registry.projects.filter((project) => project.id !== id);
      yield* persist(
        { ...registry, projects, boards: registry.boards.filter((board) => board.projectId !== id) },
        caller,
      );
      yield* dropBoards(owned);
      return { deleted: true as const };
    });

    const createBoard = Effect.fn(function* (
      req: { readonly projectId: ProjectId; readonly name: string; readonly id?: BoardId },
      caller: Caller,
    ) {
      yield* requireScope(caller, "write");
      yield* findIn(registry.projects, req.projectId, `Project ${req.projectId}`);
      const id = req.id ?? newBoardId(req.name, idsOf(registry.boards));
      if (idsOf(registry.boards).has(id)) return yield* conflict(`Board ${id}`);
      const now = yield* nowIso;
      const board: BoardRecord = {
        id,
        projectId: req.projectId,
        name: req.name,
        settled: false,
        settledAt: null,
        createdAt: now,
        updatedAt: now,
      };
      yield* persist({ ...registry, boards: [...registry.boards, board] }, caller);
      return yield* summary(board);
    });

    const updateBoard = Effect.fn(function* (
      id: BoardId,
      req: Parameters<WorkspaceHandlers["updateBoard"]>[1],
      caller: Caller,
    ) {
      yield* requireScope(caller, "write");
      const current = yield* findIn(registry.boards, id, `Board ${id}`);
      if (req.projectId !== undefined) yield* findIn(registry.projects, req.projectId, `Project ${req.projectId}`);
      const board = applyBoardPatch(current, req, yield* nowIso);
      yield* persist({ ...registry, boards: replaceIn(registry.boards, board) }, caller);
      return yield* summary(board);
    });

    const deleteBoard = Effect.fn(function* (id: BoardId, caller: Caller) {
      yield* requireHuman(caller, "delete boards");
      if (id === DEFAULT_BOARD_ID) return yield* badRequest("Board main cannot be deleted.");
      yield* findIn(registry.boards, id, `Board ${id}`);
      yield* persist({ ...registry, boards: registry.boards.filter((board) => board.id !== id) }, caller);
      yield* dropBoards([id]);
      return { deleted: true as const };
    });

    const view = Effect.fn(function* (caller: Caller) {
      yield* requireScope(caller, "read");
      return {
        projects: registry.projects,
        boards: yield* Effect.forEach(registry.boards, summary),
        palette: yield* currentPalette(),
      };
    });

    const feed = Effect.fn(function* (query: FeedQuery, caller: Caller) {
      yield* requireScope(caller, "read");
      const active = registry.boards.filter((board) => !board.settled);
      const sources = yield* Effect.forEach(active, (board) =>
        Effect.flatMap(ensureOpen(board.id), (open) =>
          Effect.map(open.store.snapshot(), (state) => ({ board, state })),
        ),
      );
      return recentFeed(sources, query);
    });

    const assetPolicy = {
      store: Context.get(context, AssetStore),
      budgetBytes: opts.assetBudgetBytes ?? DEFAULT_ASSET_BUDGET_BYTES,
      cardContents: () =>
        Effect.map(
          Effect.forEach(registry.boards, (record) =>
            Effect.flatMap(ensureOpen(record.id), (open) => open.store.snapshot()),
          ),
          (states) => states.flatMap((state) => state.cards.map((card) => card.content)),
        ),
    };

    return {
      main: main.handlers,
      board: (id) => run(Effect.map(ensureOpen(id), (open) => open.handlers)),
      view: (caller) => run(view(caller)),
      feed: (query, caller) => run(feed(query, caller)),
      createProject: (req, caller) => run(createProject(req, caller)),
      updateProject: (id, req, caller) => run(updateProject(id, req, caller)),
      deleteProject: (id, caller) => run(deleteProject(id, caller)),
      createBoard: (req, caller) => run(createBoard(req, caller)),
      updateBoard: (id, req, caller) => run(updateBoard(id, req, caller)),
      deleteBoard: (id, caller) => run(deleteBoard(id, caller)),
      uploadAsset: (upload, caller) => run(uploadAsset(upload, caller, assetPolicy)),
      readAsset: (name) => runPromise(readAsset(assetPolicy.store, name)),
    } satisfies WorkspaceHandlers;
  });
