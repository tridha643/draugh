import { createHash } from "node:crypto";
import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";
import { agentCaller, cid, makeFakeEventBus } from "../../../test/fakes.ts";
import { errorOf, human, input, messages, open, race, run, sql, withTempBoard } from "../../../test/board-store.ts";
import { forkCard } from "../../control/cards.ts";
import { createInstances } from "../../control/instances.ts";
import { shownState } from "../../control/shown-view.ts";
import type { CardRecord } from "../../domain/board.ts";
import { BoardStore, type BoardStoreShape } from "../../ports/board-store.ts";
import type { EventBus } from "../../ports/events.ts";
import { boardKey } from "./database.ts";

const controls = [{ key: "on", label: "On", type: "toggle", default: false }];
const content = `<script type="application/json" id="draugh-props">${JSON.stringify({ controls })}</script>`;
const frame = { x: 0, y: 0, w: 200, h: 100, zIndex: 1, heightMode: "fixed" } as const;

const grid = (idempotencyKey: string, more = {}) =>
  createInstances(
    { sourceId: cid("button"), instances: [{}, { values: { on: true } }], idempotencyKey, ...more },
    agentCaller,
  );

const withButton = (check: (dir: string, store: BoardStoreShape, on: ReturnType<typeof using>) => Promise<void>) =>
  withTempBoard(async (dir) => {
    const store = await open(dir);
    await run(store.commitCard(input({ id: cid("button"), title: "Button", content, frame })));
    await check(dir, store, using(store));
  });

const using = (store: BoardStoreShape, bus = makeFakeEventBus()) => ({
  bus,
  provide: <A, E>(effect: Effect.Effect<A, E, BoardStore | EventBus>) =>
    effect.pipe(Effect.provideService(BoardStore, store), Effect.provide(bus.layer)),
});

const spots = (cards: ReadonlyArray<Pick<CardRecord, "frame">>) => cards.map(({ frame: { x, y } }) => `${x},${y}`);
const loggedSeqs = async (dir: string) =>
  (await sql<{ seq: string }[]>`select seq from draugh_events where board=${boardKey(dir)} order by seq`).map((row) =>
    Number(row.seq),
  );

describe("adapters/kyber/store instances", () => {
  it("writes a revision, a sequence number and one event for each instance", () =>
    withButton(async (dir, store, { bus, provide }) => {
      const { cards } = await run(provide(grid("grid")));
      expect(cards.map(({ seq, rev }) => [seq, rev])).toEqual([
        [2, 1],
        [3, 1],
      ]);
      expect(await loggedSeqs(dir)).toEqual([2, 3]);
      const event = { type: "card.written", instance: agentCaller.instance, authorKind: "agent", markId: null };
      expect(bus.log).toEqual(cards.map(({ id, seq }) => ({ ...event, seq, cardId: id, at: expect.any(String) })));
      expect(await run(store.history(cards[1]!.id, 5))).toMatchObject([{ rev: 1, message: "instance of button" }]);
    }));

  it("validates a saved view against the restored source even after another edit", () =>
    withButton(async (_dir, store, { provide }) => {
      const { cards } = await run(provide(grid("grid")));
      const target = (await run(store.snapshot())).head!;
      const id = cid("button");
      const edit = async (idempotencyKey: string) => {
        const baseVersion = (await run(store.getCard(id)))!.baseVersion;
        await run(store.commitCard(input({ id, baseVersion, content: "<button/>", idempotencyKey })));
      };
      await edit("before");
      await run(store.restoreBoard(target, human));
      await edit("after");
      const instance = (await run(store.getCard(cards[1]!.id)))!;
      const view = { rev: 1, component: { id, rev: 3 }, props: { on: true } };
      const check = (on: boolean | string) => provide(shownState(instance, undefined, { ...view, props: { on } }));
      expect(await run(check(true))).toEqual({ cardRev: 1, view });
      expect(await errorOf(check("invalid"))).toMatchObject({ _tag: "BadRequestError" });
    }));

  it("keeps two grids created at the same time apart", () =>
    withButton(async (dir, store) => {
      const exits = await race(dir, [grid("one"), grid("two")]);
      expect(exits.every(Exit.isSuccess)).toBe(true);
      const { cards } = await run(store.snapshot());
      expect(cards).toHaveLength(5);
      expect(new Set(spots(cards)).size).toBe(5);
    }));

  it("writes one grid when the same request arrives twice at once", () =>
    withButton(async (dir, store) => {
      const [first, second] = await race(dir, [grid("grid"), grid("grid")]);
      expect(second).toEqual(first);
      expect((await run(store.snapshot())).cards).toHaveLength(3);
    }));

  it("never confuses a caller's key with the keys of a grid's cells", () =>
    withButton(async (_dir, store, { provide }) => {
      const unrelated = input({ id: cid("other"), idempotencyKey: "grid/1", frame: { ...frame, y: 5_000 } });
      await run(store.commitCard(unrelated));
      const fork = forkCard({ sourceId: cid("button"), idempotencyKey: "grid/0" }, agentCaller);
      await run(provide(fork));
      expect((await run(provide(grid("grid")))).cards).toHaveLength(2);
    }));

  it("explains a missing source and writes nothing", () =>
    withButton(async (dir, store, { provide }) => {
      await run(store.deleteCard(cid("button"), human));
      const before = await messages(dir);
      expect(await errorOf(provide(grid("grid")))).toMatchObject({
        _tag: "NotFoundError",
        message: "card button not found",
      });
      expect(await messages(dir)).toEqual(before);
    }));

  it("saves one retry record for the whole grid", () =>
    withButton(async (dir, _store, { provide }) => {
      const { cards } = await run(provide(grid("grid")));
      const rows = await sql<{ fingerprint: string; card: string }[]>`
        select fingerprint, card from draugh_idempotency where board=${boardKey(dir)} order by ordinal desc`;
      const request = { sourceId: "button", instances: [{}, { values: { on: true } }], idempotencyKey: "grid" };
      expect(rows).toHaveLength(2);
      expect(rows[0]?.fingerprint).toBe(
        createHash("sha256")
          .update(JSON.stringify(["instances", request]))
          .digest("hex"),
      );
      expect(JSON.parse(rows[0]!.card)).toMatchObject(cards.map(({ id }) => ({ id })));
    }));

  it("refuses a key another write used, and a used grid key for another request", () =>
    withButton(async (_dir, store, { provide }) => {
      await run(store.commitCard(input({ id: cid("other"), idempotencyKey: "taken" })));
      const reused = { _tag: "ConflictError", message: "Idempotency-Key reused with a different payload" };
      expect(await errorOf(provide(grid("taken")))).toMatchObject(reused);
      await run(provide(grid("grid")));
      expect(await errorOf(provide(grid("grid", { columns: 1 })))).toMatchObject(reused);
      expect(await errorOf(store.commitCard(input({ id: cid("late"), idempotencyKey: "grid" })))).toMatchObject(reused);
    }));

  it("replays a finished grid after its source and its instances are deleted", () =>
    withButton(async (_dir, store, { bus, provide }) => {
      const once = await run(provide(grid("grid")));
      for (const id of [cid("button"), once.cards[0]!.id]) await run(store.deleteCard(id, human));
      expect(await run(provide(grid("grid")))).toEqual(once);
      expect(bus.log).toHaveLength(2);
      expect((await run(store.snapshot())).cards).toHaveLength(1);
    }));

  it("writes no part of a grid when one of its cards cannot be written", () =>
    withButton(async (dir, store, { bus, provide }) => {
      const { cards } = await run(provide(grid("grid")));
      await run(store.deleteCard(cards[0]!.id, human));
      await sql`delete from draugh_idempotency where board=${boardKey(dir)}`;
      const before = [await run(store.snapshot()), await messages(dir), await loggedSeqs(dir)];
      expect(await errorOf(provide(grid("grid")))).toMatchObject({
        _tag: "ConflictError",
        message: "card already exists",
      });
      expect([await run(store.snapshot()), await messages(dir), await loggedSeqs(dir)]).toEqual(before);
      expect(bus.log).toHaveLength(2);
    }));

  it("writes no part of a grid that reaches past the largest number", () =>
    withButton(async (dir, _store, { provide }) => {
      const huge = grid("grid", { frame: { x: 1e308, y: 0, w: 1e308 } });
      expect(await errorOf(provide(huge))).toMatchObject({ _tag: "BadRequestError", issues: [{ path: "frame" }] });
      expect((await run((await open(dir)).snapshot())).cards.map(({ id }) => id)).toEqual(["button"]);
    }));
});
