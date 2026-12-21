import { Effect, Exit, Layer, Scope } from "effect";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  humanCaller,
  makeFakeAssetStore,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeHydrator,
  mid,
} from "../../../test/fakes.ts";
import { errorOf, input, markDraft, open, run, sql, withTempBoard } from "../../../test/board-store.ts";
import { readAnnotations } from "../../control/canvas.ts";
import { getBoardSnapshot, readCard, readCards } from "../../control/cards.ts";
import { listMarks } from "../../control/marks.ts";
import { makeWorkspaceHandlers } from "../../control/workspace.ts";
import { baseVersionOf } from "../../domain/board.ts";
import { DEFAULT_PROJECT_ID } from "../../domain/workspace.ts";
import { BoardStore, type BoardStoreShape } from "../../ports/board-store.ts";
import { WorkspaceStore } from "../../ports/workspace.ts";
import { boardKey } from "./database.ts";
import { makeBoardStore } from "./store.ts";
import { makeWorkspaceStore } from "./workspace.ts";

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

const makeDeferred = (): Deferred => {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

interface QueryStats {
  boardQueries: number;
  boardFullRows: number;
  bodyQueries: number;
  bodyVersionsRequested: number;
}

interface QueryHooks {
  onBoardQuery?: (index: number, runQuery: () => Promise<unknown>) => Promise<unknown>;
  onBodyQuery?: (index: number, runQuery: () => Promise<unknown>) => Promise<unknown>;
}

const instrumentSql = (base: Sql, hooks: QueryHooks = {}) => {
  const stats: QueryStats = { boardQueries: 0, boardFullRows: 0, bodyQueries: 0, bodyVersionsRequested: 0 };
  const reset = () => {
    stats.boardQueries = 0;
    stats.boardFullRows = 0;
    stats.bodyQueries = 0;
    stats.bodyVersionsRequested = 0;
  };
  const proxy = new Proxy(base, {
    apply(target, _thisArg, argArray) {
      const [strings, ...params] = argArray as [TemplateStringsArray, ...unknown[]];
      const text = strings.join("?");
      const invoke = () => (target as (...args: unknown[]) => Promise<unknown>)(...argArray);
      if (text.includes("from draugh_boards")) {
        const index = (stats.boardQueries += 1);
        const execute = async () => {
          const rows = (await invoke()) as ReadonlyArray<{ state?: string | null }>;
          if (rows[0]?.state !== undefined && rows[0].state !== null) stats.boardFullRows += 1;
          return rows;
        };
        return hooks.onBoardQuery ? hooks.onBoardQuery(index, execute) : execute();
      }
      if (text.includes("from draugh_bodies")) {
        const index = (stats.bodyQueries += 1);
        const arrayParam = params.find(
          (param): param is { readonly value: ReadonlyArray<unknown> } =>
            typeof param === "object" && param !== null && "value" in param && Array.isArray(param.value),
        );
        if (arrayParam !== undefined) stats.bodyVersionsRequested += arrayParam.value.length;
        return hooks.onBodyQuery ? hooks.onBodyQuery(index, invoke) : invoke();
      }
      return invoke();
    },
  });
  return { sql: proxy, stats, reset };
};

const seedBoard = async (dir: string, count: number) => {
  const store = await open(dir);
  for (let i = 1; i <= count; i += 1) {
    await run(
      store.commitCard(
        input({
          id: cid(`card-${i}`),
          title: `Card ${i}`,
          content: `<main>body-${i}-${"x".repeat(256)}</main>`,
          idempotencyKey: `seed-${i}`,
        }),
      ),
    );
  }
  await run(store.saveMark(markDraft("m1")));
  return store;
};

describe("adapters/kyber/store batched reads and lazy body loading", () => {
  it("batches 16 concurrent cold and post-write snapshots into one decode and one body load", () =>
    withTempBoard(async (dir) => {
      const writer = await seedBoard(dir, 6);
      const traced = instrumentSql(sql);
      const reader = await run(makeBoardStore(traced.sql, dir));
      traced.reset();

      const cold = await Promise.all(Array.from({ length: 16 }, () => run(reader.snapshot())));
      expect(cold[0]?.cards).toHaveLength(6);
      for (const snap of cold) expect(snap).toBe(cold[0]);
      expect(traced.stats.boardQueries).toBe(2);
      expect(traced.stats.boardFullRows).toBe(1);
      expect(traced.stats.bodyQueries).toBe(1);
      expect(traced.stats.bodyVersionsRequested).toBe(6);

      // Update a single card from a separate store (another process) and fire 16 concurrent reads.
      const card1 = cold[0]!.cards.find((card) => card.id === cid("card-1"))!;
      await run(
        writer.commitCard(
          input({
            id: cid("card-1"),
            content: "<main>updated-card-1</main>",
            baseVersion: card1.baseVersion,
            idempotencyKey: "edit-1",
          }),
        ),
      );
      traced.reset();

      const postWrite = await Promise.all(Array.from({ length: 16 }, () => run(reader.snapshot())));
      for (const snap of postWrite) expect(snap).toBe(postWrite[0]);
      expect(postWrite[0]?.cards.find((card) => card.id === cid("card-1"))?.content).toBe(
        "<main>updated-card-1</main>",
      );
      expect(traced.stats.boardQueries).toBe(2);
      expect(traced.stats.boardFullRows).toBe(1);
      expect(traced.stats.bodyQueries).toBe(1);
      expect(traced.stats.bodyVersionsRequested).toBe(1);

      // Concurrent full snapshots hitting the same snapshot entry while body hydration is in flight share one body query.
      const bodyStarted = makeDeferred();
      const bodyGate = makeDeferred();
      const gated = instrumentSql(sql, {
        onBodyQuery: async (index, runQuery) => {
          if (index === 1) {
            bodyStarted.resolve();
            await bodyGate.promise;
          }
          return runQuery();
        },
      });
      const gatedReader = await run(makeBoardStore(gated.sql, dir));
      await run(gatedReader.snapshotMeta!());
      gated.reset();

      const snapA = run(gatedReader.snapshot());
      await bodyStarted.promise;
      const snapB = run(gatedReader.snapshot());
      bodyGate.resolve();
      const [fullA, fullB] = await Promise.all([snapA, snapB]);
      expect(fullA).toBe(fullB);
      expect(gated.stats.bodyQueries).toBe(1);
      expect(gated.stats.bodyVersionsRequested).toBe(6);
    }));

  it("gives waiters arriving after SELECT started a follow-up read that sees cross-process commits and autofit", () =>
    withTempBoard(async (dir) => {
      const writer = await open(dir);
      const v1 = await run(
        writer.commitCard(
          input({
            id: cid("hero"),
            kind: "md",
            content: "# v1",
            frame: { x: 0, y: 0, w: 560, h: 200, zIndex: 0, heightMode: "auto" },
          }),
        ),
      );

      let firstSelectRan = makeDeferred();
      let releaseFirst = makeDeferred();
      let pauseIndex = 1;
      const traced = instrumentSql(sql, {
        onBoardQuery: async (index, runQuery) => {
          const result = await runQuery();
          if (index === pauseIndex) {
            firstSelectRan.resolve();
            await releaseFirst.promise;
          }
          return result;
        },
      });
      const reader = await run(makeBoardStore(traced.sql, dir));
      traced.reset();

      // Wave 1 executes SELECT against Postgres (seeing v1), then pauses before resolving.
      const wave1 = run(reader.snapshot());
      await firstSelectRan.promise;

      // Cross-process commit finishes while Wave 1 is still in flight.
      await run(
        writer.commitCard(
          input({
            id: cid("hero"),
            kind: "md",
            content: "# v2",
            baseVersion: v1.baseVersion,
            idempotencyKey: "k-v2",
          }),
        ),
      );

      // Waiters arriving after the commit must get Wave 2 (which sees v2) and share one follow-up SELECT.
      const wave2a = run(reader.snapshot());
      const wave2b = run(reader.snapshotMeta!());
      releaseFirst.resolve();

      const [r1, r2a, r2b] = await Promise.all([wave1, wave2a, wave2b]);
      expect(r1.seq).toBe(1);
      expect(r1.cards[0]?.content).toBe("# v1");
      expect(r2a.seq).toBe(2);
      expect(r2a.cards[0]?.content).toBe("# v2");
      expect(r2b.seq).toBe(2);
      expect(traced.stats.boardQueries).toBe(2);

      // Same race for syncAutoFitHeight (raises seq without changing head).
      traced.reset();
      firstSelectRan = makeDeferred();
      releaseFirst = makeDeferred();
      pauseIndex = 1;

      const fitWave1 = run(reader.snapshotMeta!());
      await firstSelectRan.promise;
      await run(writer.syncAutoFitHeight(cid("hero"), 500));
      const fitWave2 = run(reader.snapshotMeta!());
      releaseFirst.resolve();

      const [f1, f2] = await Promise.all([fitWave1, fitWave2]);
      expect(f1.seq).toBe(2);
      expect(f1.cards[0]?.frame.h).toBe(200);
      expect(f2.seq).toBe(3);
      expect(f2.cards[0]?.frame.h).toBe(500);
    }));

  it("isolates read failures across waves and recovers cleanly after errors, deletion, and missing bodies", () =>
    withTempBoard(async (dir) => {
      const writer = await open(dir);
      const card = await run(writer.commitCard(input({ id: cid("hero"), content: "<main>ok</main>" })));

      const gateEntered = makeDeferred();
      const releaseFailure = makeDeferred();
      let failNext = true;
      const traced = instrumentSql(sql, {
        onBoardQuery: async (index, runQuery) => {
          if (failNext && index === 1) {
            failNext = false;
            gateEntered.resolve();
            await releaseFailure.promise;
            throw new Error("transient db failure");
          }
          return runQuery();
        },
      });
      const reader = await run(makeBoardStore(traced.sql, dir));
      traced.reset();

      // Wave 1 fails transiently; Wave 2 waiting behind it still runs and succeeds.
      const failingWave = errorOf(reader.snapshot());
      await gateEntered.promise;
      const recoveringWave = run(reader.snapshot());
      releaseFailure.resolve();

      expect(await failingWave).toMatchObject({ _tag: "InternalError", cause: { message: "transient db failure" } });
      expect((await recoveringWave).cards[0]?.content).toBe("<main>ok</main>");

      // Two waiters queued in Wave 2 both observe a deletion error if the board vanishes before Wave 2 runs.
      await withTempBoard(async (delDir) => {
        const w1Started = makeDeferred();
        const w1Gate = makeDeferred();
        const delTraced = instrumentSql(sql, {
          onBoardQuery: async (index, runQuery) => {
            const res = await runQuery();
            if (index === 1) {
              w1Started.resolve();
              await w1Gate.promise;
            }
            return res;
          },
        });
        const delReader = await run(makeBoardStore(delTraced.sql, delDir));
        delTraced.reset();
        const wave1 = run(delReader.snapshotMeta!());
        await w1Started.promise;
        await sql`delete from draugh_boards where board=${boardKey(delDir)}`;
        const wave2a = errorOf(delReader.snapshotMeta!());
        const wave2b = errorOf(delReader.snapshotMeta!());
        w1Gate.resolve();
        expect((await wave1).seq).toBe(0);
        expect(await wave2a).toMatchObject({ _tag: "InternalError", cause: { message: "Board deleted" } });
        expect(await wave2b).toMatchObject({ _tag: "InternalError", cause: { message: "Board deleted" } });
      });

      // Board deletion clears cached entry so recreating an empty board at seq 0 / head null never returns stale cache.
      await withTempBoard(async (recreateDir) => {
        const emptyStore = await run(makeBoardStore(sql, recreateDir, "peach"));
        expect((await run(emptyStore.snapshotMeta!())).palette).toBe("peach");
        await sql`delete from draugh_boards where board=${boardKey(recreateDir)}`;
        expect(await errorOf(emptyStore.snapshotMeta!())).toMatchObject({
          _tag: "InternalError",
          cause: { message: "Board deleted" },
        });
        await run(makeBoardStore(sql, recreateDir, "light"));
        expect((await run(emptyStore.snapshotMeta!())).palette).toBe("light");
      });

      // Missing body failure is not cached on hydrating/loadingCards, so restoring the body recovers.
      const fresh = await open(dir);
      const version = baseVersionOf(card.content);
      await sql`delete from draugh_bodies where board=${boardKey(dir)} and version=${version}`;
      expect(await errorOf(fresh.getCard(cid("hero")))).toMatchObject({
        _tag: "InternalError",
        cause: { message: "Missing card body" },
      });
      expect(await errorOf(fresh.snapshot())).toMatchObject({
        _tag: "InternalError",
        cause: { message: "Missing card body" },
      });
      await sql`insert into draugh_bodies(board,version,body) values (${boardKey(dir)},${version},${Buffer.from(card.content)})`;
      expect((await run(fresh.getCard(cid("hero"))))?.content).toBe("<main>ok</main>");
      expect((await run(fresh.snapshot())).cards[0]?.content).toBe("<main>ok</main>");
    }));

  it("avoids loading unused card bodies for metadata reads, single card reads, batch card reads, and history", () =>
    withTempBoard(async (dir) => {
      const writer = await seedBoard(dir, 6);
      const historySha = (await run(writer.boardHistory(1)))[0]!.sha;
      const traced = instrumentSql(sql);
      const reader = await run(makeBoardStore(traced.sql, dir));
      traced.reset();

      // Metadata-only reads load zero card bodies.
      const meta = await run(reader.snapshotMeta!());
      expect(meta.cards).toHaveLength(6);
      expect(await run(reader.getMark(mid("m1")))).not.toBeNull();
      expect(await run(reader.history(cid("card-1"), 5))).toHaveLength(1);
      expect(await run(reader.getCard(cid("ghost")))).toBeNull();
      expect(traced.stats.bodyQueries).toBe(0);

      // Single card read loads only that 1 card's body, then reuses object identity on warm reads.
      const firstC1 = await run(reader.getCard(cid("card-1")));
      expect(firstC1?.content).toContain("body-1");
      expect(traced.stats.bodyQueries).toBe(1);
      expect(traced.stats.bodyVersionsRequested).toBe(1);

      traced.reset();
      const secondC1 = await run(reader.getCard(cid("card-1")));
      expect(secondC1).toBe(firstC1);
      expect(traced.stats.bodyQueries).toBe(0);

      // Concurrent cold getCard calls for the same card share one body load.
      const bodyGate = makeDeferred();
      const bodyStarted = makeDeferred();
      const gated = instrumentSql(sql, {
        onBodyQuery: async (index, runQuery) => {
          if (index === 1) {
            bodyStarted.resolve();
            await bodyGate.promise;
          }
          return runQuery();
        },
      });
      const gatedReader = await run(makeBoardStore(gated.sql, dir));
      await run(gatedReader.snapshotMeta!());
      gated.reset();

      const c2a = run(gatedReader.getCard(cid("card-2")));
      await bodyStarted.promise;
      const c2b = run(gatedReader.getCard(cid("card-2")));
      bodyGate.resolve();
      const [loadedA, loadedB] = await Promise.all([c2a, c2b]);
      expect(loadedA).toBe(loadedB);
      expect(gated.stats.bodyQueries).toBe(1);
      expect(gated.stats.bodyVersionsRequested).toBe(1);

      // Batch getCards loads only requested missing bodies and reuses already-loaded ones.
      traced.reset();
      const batch = await run(reader.getCards!([cid("card-1"), cid("card-3"), cid("ghost")]));
      expect(batch.map((c) => c.id)).toEqual([cid("card-1"), cid("card-3")]);
      expect(traced.stats.bodyQueries).toBe(1);
      expect(traced.stats.bodyVersionsRequested).toBe(1);
      traced.reset();
      expect(await run(reader.getCard(cid("card-3")))).toEqual(batch[1]);
      expect(traced.stats.bodyQueries).toBe(0);

      // After an unrelated card is edited, an unchanged previously loaded card needs zero body queries.
      const c4 = (await run(writer.getCard(cid("card-4"))))!;
      await run(
        writer.commitCard(
          input({
            id: cid("card-4"),
            content: "<main>c4-v2</main>",
            baseVersion: c4.baseVersion,
            idempotencyKey: "e4",
          }),
        ),
      );
      traced.reset();
      expect((await run(reader.getCard(cid("card-1"))))?.content).toContain("body-1");
      expect(traced.stats.bodyQueries).toBe(0);

      // contentAt checks metadata without loading current card bodies, then loads only the revision's body.
      const freshTraced = instrumentSql(sql);
      const freshReader = await run(makeBoardStore(freshTraced.sql, dir));
      freshTraced.reset();
      expect(await run(freshReader.contentAt(cid("card-5"), historySha))).toContain("body-5");
      expect(freshTraced.stats.bodyQueries).toBe(1);
      expect(freshTraced.stats.bodyVersionsRequested).toBe(1);
    }));

  it("keeps board list, marks, annotations, and workspace body-free while single/batch card reads and asset eviction load bodies", () =>
    withTempBoard(async (dir) => {
      await seedBoard(dir, 5);
      const traced = instrumentSql(sql);
      const openWorkspace = async () => {
        const mainStore: BoardStoreShape = await run(makeBoardStore(traced.sql, dir));
        const wsStore = makeWorkspaceStore({
          sql: traced.sql,
          boardDir: dir,
          fetchImpl: () => Promise.reject(new Error("offline")),
          allowedWebhookHosts: new Set(),
        });
        const layer = Layer.mergeAll(
          Layer.succeed(BoardStore, mainStore),
          makeFakeCapture().layer,
          makeFakeEventBus().layer,
          makeFakeHydrator([]).layer,
          makeFakeAuthStore().layer,
          Layer.succeed(WorkspaceStore, wsStore),
          assets.layer,
        );
        const scope = await run(Scope.make());
        const workspace = await run(
          makeWorkspaceHandlers({ getHeldConnections: () => 0, assetBudgetBytes: 8 }).pipe(
            Effect.provide(layer),
            Scope.provide(scope),
          ),
        );
        return { workspace, close: () => run(Scope.close(scope, Exit.void)) };
      };
      const assets = makeFakeAssetStore();
      const first = await openWorkspace();
      let cold: Awaited<ReturnType<typeof openWorkspace>> | undefined;
      try {
        // Create a second board with cards so workspace.view and feed read multiple boards.
        const second = await first.workspace.createBoard(
          { projectId: DEFAULT_PROJECT_ID, name: "Second" },
          humanCaller,
        );
        const secondBoard = await first.workspace.board(second.id);
        await secondBoard.putCard(
          cid("other"),
          { kind: "md", content: "# second board body", baseVersion: null, idempotencyKey: "k-other" },
          agentCaller,
        );

        // Fresh workspace over the same database so every board store starts cold.
        cold = await openWorkspace();
        traced.reset();

        // Workspace view, feed, board list, marks, and annotations must load zero card bodies.
        const wsView = await cold.workspace.view(agentCaller);
        expect(wsView.boards).toHaveLength(2);
        expect((await cold.workspace.feed({}, agentCaller)).items).toHaveLength(6);
        const boardViewA = await cold.workspace.main.snapshot({}, agentCaller);
        const boardViewB = await cold.workspace.main.snapshot({}, agentCaller);
        expect(boardViewA).toBe(boardViewB);
        expect(boardViewA.cards).toHaveLength(5);
        expect((await cold.workspace.main.listMarks({}, agentCaller)).items).toHaveLength(1);
        expect((await cold.workspace.main.readAnnotations({}, agentCaller)).marks).toHaveLength(1);
        expect(traced.stats.bodyQueries).toBe(0);

        // Workspace palette override applies to body-free board reads and preserves view identity.
        await (await cold.workspace.board(second.id)).setPalette({ palette: "black" }, humanCaller);
        traced.reset();
        const overA = await cold.workspace.main.snapshot({}, agentCaller);
        const overB = await cold.workspace.main.snapshot({}, agentCaller);
        expect(overA.palette).toBe("black");
        expect(overA).toBe(overB);
        expect(traced.stats.bodyQueries).toBe(0);

        // Direct control functions also stay body-free on a fresh Kyber store.
        const controlStore = await run(makeBoardStore(traced.sql, dir));
        const runOn = <A, E>(effect: Effect.Effect<A, E, BoardStore>) =>
          run(effect.pipe(Effect.provideService(BoardStore, controlStore)));
        traced.reset();
        expect((await runOn(getBoardSnapshot({}, agentCaller))).cards).toHaveLength(5);
        expect((await runOn(listMarks({}, agentCaller))).items).toHaveLength(1);
        expect((await runOn(readAnnotations({}, agentCaller))).marks).toHaveLength(1);
        expect(traced.stats.bodyQueries).toBe(0);

        // Single and batch card reads load only the requested bodies.
        expect((await runOn(readCard(cid("card-2"), {}, agentCaller)))?.content).toContain("body-2");
        expect(traced.stats.bodyQueries).toBe(1);
        expect(traced.stats.bodyVersionsRequested).toBe(1);
        traced.reset();
        const batch = await runOn(readCards([cid("card-3"), cid("card-2"), cid("missing")], {}, agentCaller));
        expect(batch.items.map((c) => c.id)).toEqual([cid("card-3"), cid("card-2")]);
        expect(batch.missing).toEqual([cid("missing")]);
        expect(traced.stats.bodyQueries).toBe(1);
        expect(traced.stats.bodyVersionsRequested).toBe(1);

        // Asset upload eviction still reads full card bodies so referenced assets are preserved.
        const kept = await cold.workspace.uploadAsset(
          { contentType: "text/plain", bytes: Buffer.from("keep") },
          agentCaller,
        );
        await cold.workspace.main.putCard(
          cid("asset-ref"),
          { kind: "md", content: `![kept](${kept.url})`, baseVersion: null, idempotencyKey: "k-asset" },
          agentCaller,
        );
        await cold.workspace.uploadAsset({ contentType: "text/plain", bytes: Buffer.from("drop") }, agentCaller);
        await cold.workspace.uploadAsset({ contentType: "text/plain", bytes: Buffer.from("next") }, agentCaller);
        expect(await cold.workspace.readAsset(kept.url.slice(3))).toEqual(Buffer.from("keep"));
      } finally {
        await cold?.close();
        await first.close();
      }
    }));
});
