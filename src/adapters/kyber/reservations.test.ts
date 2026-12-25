import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";
import { agentCaller, bid, cid, humanCaller, iid } from "../../../test/fakes.ts";
import { errorOf, input, open, openWithCards, race, run, sql, withTempBoard } from "../../../test/board-store.ts";
import { updateReservation } from "../../control/reservations.ts";
import type { Hold } from "../../domain/reservation-hold.ts";
import { ConflictError } from "../../ports/errors.ts";
import { boardKey, connectDatabase } from "./database.ts";
import { makeBoardStore } from "./store.ts";
import { makeWorkspaceStore } from "./workspace.ts";

const card = { kind: "card", id: cid("a") } as const;
const claude = { ...agentCaller, instance: iid("claude@mac") };
const hold = (instance: string, overrides: Partial<Hold> = {}): Hold => ({
  instance: iid(instance),
  note: null,
  since: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:10:00.000Z",
  wantedBy: null,
  ...overrides,
});
const DURING = "2026-01-01T00:09:59.999Z";

describe("adapters/kyber/reservations", () => {
  it("gives a card to one of two agents that claim at once, and queues the other", async () => {
    await withTempBoard(async (dir) => {
      await openWithCards(dir, ["a"]);
      const claims = [agentCaller, claude].map((caller) =>
        updateReservation({ action: "claim", target: card }, caller),
      );
      const views = (await race(dir, claims)).map((exit) => (Exit.isSuccess(exit) ? exit.value : null));
      expect(views.map((view) => view?.held).toSorted()).toEqual([false, true]);
      const winner = views.find((view) => view?.held)?.reservation?.instance;
      const waiting = views.find((view) => !view?.held)?.reservation;
      expect(waiting?.instance).toBe(winner);
      expect([winner, waiting?.wantedBy].toSorted()).toEqual(["claude@mac", "codex@vps-1"]);
    });
  });

  it("survives a restart and stops listing a reservation once it ends", async () => {
    await withTempBoard(async (dir) => {
      const saved = hold("codex@vps-1", { note: "copy", wantedBy: iid("claude@mac") });
      expect(await run((await open(dir)).changeReservation(card, () => saved))).toEqual(saved);
      const store = await open(dir);
      expect(await run(store.readReservations(DURING))).toEqual([{ target: card, ...saved }]);
      expect(await run(store.readReservations(saved.expiresAt))).toEqual([]);
      await run(store.changeReservation(card, (was) => (was?.note === "copy" ? null : was)));
      expect(await run(store.readReservations(DURING))).toEqual([]);
    });
  });

  it("adds reservations to a database from an older version", async () => {
    await withTempBoard(async (dir) => {
      const schema = `reservations_${boardKey(dir).slice(0, 16)}`;
      const url = new URL(process.env["DRAUGH_TEST_DATABASE_URL"]!);
      url.searchParams.set("search_path", schema);
      await sql`create schema ${sql(schema)}`;
      try {
        const older = await connectDatabase(url.href);
        await older`drop table draugh_reservations`;
        await older.end();
        const upgraded = await connectDatabase(url.href);
        try {
          const store = await run(makeBoardStore(upgraded, dir));
          await run(store.changeReservation(card, () => hold("codex@vps-1")));
          expect(await run(store.readReservations(DURING))).toHaveLength(1);
        } finally {
          await upgraded.end();
        }
      } finally {
        await sql`drop schema ${sql(schema)} cascade`;
      }
    });
  });

  it("changes nothing when a change is refused", async () => {
    await withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.changeReservation(card, () => hold("codex@vps-1")));
      const refusal = new ConflictError({ message: "no", currentBaseVersion: null });
      expect(await errorOf(store.changeReservation(card, () => refusal))).toBe(refusal);
      expect(await run(store.readReservations(DURING))).toHaveLength(1);
    });
  });

  it("never blocks a write by another agent, moves the sequence or weakens its baseVersion check", async () => {
    await withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a"]);
      const before = await run(store.snapshot());
      await run(store.changeReservation(card, () => hold("claude@mac")));
      expect(await run(store.snapshot())).toEqual(before);
      const baseVersion = before.cards[0]?.baseVersion ?? null;
      const edit = input({ id: card.id, content: "<p>2</p>", baseVersion, idempotencyKey: "k2" });
      expect(await run(store.commitCard(edit))).toMatchObject({ rev: 2 });
      expect(await errorOf(store.commitCard({ ...edit, content: "<p>3</p>", idempotencyKey: "k3" }))).toMatchObject({
        _tag: "ConflictError",
      });
    });
  });

  it("keeps boards apart, forgets a revoked agent and goes away with its board", async () => {
    await withTempBoard(async (dir) => {
      const side = join(dir, "boards", "side");
      mkdirSync(side, { recursive: true });
      const [main, second] = [await open(dir), await open(side)];
      const frame = { kind: "frame", id: card.id } as never;
      await run(main.changeReservation(card, () => hold("codex@vps-1")));
      await run(main.changeReservation(frame, () => hold("claude@mac", { wantedBy: iid("codex@vps-1") })));
      await run(second.changeReservation(card, () => hold("codex@vps-1")));
      const workspace = makeWorkspaceStore({
        sql,
        boardDir: dir,
        fetchImpl: fetch,
        allowedWebhookHosts: new Set(),
      });
      await run(workspace.dropReservations([bid("main")], agentCaller.instance));
      expect(await run(main.readReservations(DURING))).toEqual([{ target: frame, ...hold("claude@mac") }]);
      expect(await run(second.readReservations(DURING))).toMatchObject([{ instance: "codex@vps-1" }]);
      await run(workspace.dropBoard(bid("side")));
      expect(await run(second.readReservations(DURING))).toEqual([]);
      expect(await errorOf(second.changeReservation(card, () => hold("codex@vps-1")))).toMatchObject({
        _tag: "InternalError",
        cause: new Error("Board deleted"),
      });
    });
  });

  it("refuses a claim that outlives its open board", async () => {
    await withTempBoard(async (dir) => {
      const workspace = makeWorkspaceStore({ sql, boardDir: dir, fetchImpl: fetch, allowedWebhookHosts: new Set() });
      const { store } = await run(Effect.scoped(workspace.openBoard(bid("side"))));
      expect(await errorOf(store.changeReservation(card, () => hold(humanCaller.instance)))).toMatchObject({
        cause: new Error("Board closed"),
      });
    });
  });
});
