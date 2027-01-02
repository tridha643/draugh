import { Context, Effect, Exit, PubSub, Scope, Semaphore } from "effect";
import type { Caller, DeskApiHandlers, DeskEvent } from "../domain/api.ts";
import type { BoardState, BoardSummary, Palette } from "../domain/board.ts";
import {
  DEFAULT_BOARD_ID,
  boardSummaryView,
  type BoardId,
  type BoardRecord,
  type WorkspaceHandlers,
  type WorkspaceRegistry,
} from "../domain/workspace.ts";
import { DEFAULT_ASSET_BUDGET_BYTES } from "../domain/limits.ts";
import { AssetStore } from "../ports/assets.ts";
import { decodeBase64 } from "../domain/assets.ts";
import { completeSheet, uniqueHexBoard, type HexRequest } from "../domain/hex.ts";
import { submitFeedback } from "./submit-feedback.ts";
import { requireHuman } from "./feedback.ts";
import { BadRequestError, ConflictError, NotFoundError, type InternalError } from "../ports/errors.ts";
import { EventBus, type EventBusShape } from "../ports/events.ts";
import { BoardStore, readBoardMeta, type BoardStoreShape } from "../ports/board-store.ts";
import { WorkspaceStore, type BoardPorts } from "../ports/workspace.ts";
import { openAsset, readAsset, uploadAsset } from "./assets.ts";
import { makeDesignGuide, makeDeskApiHandlers, type DeskApiHandlerOptions, type DeskPorts } from "./handlers.ts";
import { type BoardEventTap, publishSignal, linkBus, tapEvent } from "./workspace-signals.ts";
import { findIn } from "./workspace-registry.ts";
import { makeBoardStateReader } from "./board-state-reader.ts";
import { makeWorkspaceEdits } from "./workspace-edits.ts";
import { dropAgent, makeReviewHandlers } from "./workspace-reviews.ts";
import { makeWorkspaceViews } from "./workspace-views.ts";
import { makePaletteOverride } from "./palette-override.ts";

interface OpenBoard {
  readonly handlers: DeskApiHandlers & { readonly boardGeneration: string | undefined };
  readonly store: BoardStoreShape;
  readonly bus: EventBusShape;
  readonly scope: Scope.Closeable | null;
}

interface WorkspaceHandlerOptions extends DeskApiHandlerOptions {
  readonly boardOrigin?: string;
  readonly assetBudgetBytes?: number;
  readonly onEvent?: BoardEventTap;
}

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
    const guide = makeDesignGuide(Context.get(context, BoardStore));
    const boards = new Map<BoardId, OpenBoard>();
    const overrideStatePalette = makePaletteOverride<BoardState>();
    const overrideMetaPalette = makePaletteOverride<BoardSummary>();
    let registry: WorkspaceRegistry = yield* storage.read();
    const readRegistry = () => registry;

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
      return Effect.map(Effect.provideContext(makeDeskApiHandlers(opts, guide, id), boardContext), (handlers) => ({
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
        bus: Context.get(boardContext, EventBus),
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

    const openOrFetch = (id: BoardId): Effect.Effect<OpenBoard, NotFoundError | InternalError> =>
      Effect.suspend(() => {
        const open = boards.get(id);
        return open !== undefined ? Effect.succeed(open) : lock.withPermits(1)(ensureOpen(id));
      });

    const { readBoards, readBoardContents, forgetBoardState } = makeBoardStateReader({
      readRegistry,
      openOrFetch,
      boardVersions: storage.boardVersions,
    });

    const closeBoard = (id: BoardId): Effect.Effect<void> =>
      Effect.suspend(() => {
        const scope = boards.get(id)?.scope ?? null;
        boards.delete(id);
        forgetBoardState(id);
        return scope === null ? Effect.void : Scope.close(scope, Exit.void);
      });

    const summary = (record: BoardRecord) =>
      Effect.flatMap(ensureOpen(record.id), (open) =>
        Effect.map(readBoardMeta(open.store), (state) => boardSummaryView(record, state, opts.boardOrigin)),
      );

    const dropBoards = (ids: ReadonlyArray<BoardId>) =>
      Effect.forEach(ids, (id) => Effect.andThen(closeBoard(id), storage.dropBoard(id)));

    const { createProject, updateProject, deleteProject, createBoard, updateBoard, deleteBoard } = makeWorkspaceEdits({
      persist,
      dropBoards,
      summary,
    });
    const { view, feed } = makeWorkspaceViews({
      readRegistry,
      readBoards,
      currentPalette,
      boardOrigin: opts.boardOrigin,
    });

    const assetPolicy = {
      store: Context.get(context, AssetStore),
      budgetBytes: opts.assetBudgetBytes ?? DEFAULT_ASSET_BUDGET_BYTES,
      cardContents: () =>
        Effect.map(Effect.forEach(registry.boards, readBoardContents, { concurrency: "unbounded" }), (found) =>
          found.flat(),
        ),
    };

    const submitHex = Effect.fn(function* (id: BoardId, req: HexRequest, caller: Caller) {
      yield* requireHuman(caller, "submit Hex feedback");
      const bytes = decodeBase64(req.dataBase64);
      if (!bytes || !completeSheet(bytes, req.contentType))
        return yield* new BadRequestError({ message: "invalid Hex contact sheet", issues: [] });
      const asset = yield* uploadAsset({ bytes, contentType: req.contentType }, caller, assetPolicy);
      // why: keep the asset pinned against eviction while locking the destination through commit.
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const board = uniqueHexBoard(registry.boards, id);
          if (board?.name !== req.boardName || (board.generation ?? null) !== req.generation)
            return yield* new ConflictError({ message: "Hex Board changed or ambiguous", currentBaseVersion: null });
          const open = yield* ensureOpen(id);
          return yield* submitFeedback(
            {
              idempotencyKey: req.id,
              message: req.transcript,
              markIds: [],
              hex: { url: asset.url, notes: req.notes },
            },
            caller,
          ).pipe(Effect.provideService(BoardStore, open.store), Effect.provideService(EventBus, open.bus));
        }),
      );
    });

    return {
      main: main.handlers,
      submitHex: (id, req, caller) => runAsset(submitHex(id, req, caller)),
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
      ...makeReviewHandlers(storage.threads),
      dropWebhooks: (instance) => runPromise(dropAgent(storage, registry.boards, [...boards.values()], instance)),
      uploadAsset: (upload, caller) => runAsset(uploadAsset(upload, caller, assetPolicy)),
      readAsset: (name) => runPromise(readAsset(assetPolicy.store, name)),
      openAsset: (name) => runPromise(openAsset(assetPolicy.store, name)),
    } satisfies WorkspaceHandlers;
  });
