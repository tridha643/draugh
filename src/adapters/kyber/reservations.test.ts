import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Effect, Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { agentCaller, bid, cid, humanCaller, iid, makeFakeEventBus } from "../../../test/fakes.ts";
import {
  errorOf,
  input,
  open,
  openWithCards,
  race,
  run,
  sql,
  withTempBoard,
  waitForBlocked,
  whileLocked,
} from "../../../test/board-store.ts";
import { updateReservation } from "../../control/reservations.ts";
import type { Caller } from "../../domain/api.ts";
import { type CanvasFrame, ShapeId } from "../../domain/canvas-shapes.ts";
import type { Hold } from "../../domain/reservation-hold.ts";
import type { ReserveRequest } from "../../domain/reservations.ts";
import { AuthStore, type AuthStoreShape } from "../../ports/auth.ts";
import { BoardStore } from "../../ports/board-store.ts";
import { ConflictError } from "../../ports/errors.ts";
import { makeAuthStore } from "../auth/store.ts";
import { boardKey, connectDatabase } from "./database.ts";
import { makeBoardStore } from "./store.ts";
import { dropReservations } from "./reservations.ts";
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
const decodeShapeId = Schema.decodeSync(ShapeId);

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
      await run(store.changeReservation(card, () => hold("claude@mac", { expiresAt: "2999-01-01T00:00:00.000Z" })));
      expect(await run(store.readReservations(new Date().toISOString()))).toHaveLength(1);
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

  const waitingCall = async (dir: string, auth: AuthStoreShape, req: ReserveRequest, caller: Caller) => {
    const store = await open(dir);
    return () =>
      run(
        updateReservation(req, caller).pipe(
          Effect.provideService(BoardStore, store),
          Effect.provideService(AuthStore, auth),
          Effect.provide(makeFakeEventBus().layer),
          Effect.result,
        ),
      );
  };

  it("refuses a claim that waited for the board while its agent was revoked", async () => {
    await withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a"]);
      const auth = makeAuthStore();
      const { token } = await run(auth.issue({ instance: iid("grok@vm"), edit: true }, humanCaller.instance));
      const claim = await waitingCall(
        dir,
        auth,
        { action: "claim", target: card },
        (await run(auth.verifyBearer(token)))!,
      );
      const { done } = await whileLocked(dir, async (waitFor) => {
        const claimed = claim();
        await waitFor(1);
        await run(auth.revoke(iid("grok@vm")));
        const cleaned = run(dropReservations(sql, [boardKey(dir)], iid("grok@vm")));
        await waitFor(2);
        return [claimed, cleaned] as const;
      });
      expect(await done[0]).toMatchObject({ failure: { message: "grok@vm no longer has access" } });
      await done[1];
      expect(await run(store.readReservations(""))).toEqual([]);
    });
  });

  it("clears a revoked agent's claim that was still being saved", async () => {
    await withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a"]);
      const { cleaned } = await sql.begin(async (tx) => {
        await tx`select board from draugh_boards where board=${boardKey(dir)} for update`;
        await tx`insert into draugh_reservations(board,kind,id,instance,since,expires_at)
          values(${boardKey(dir)},'card','a','grok@vm','1','2')`;
        const cleaned = run(dropReservations(sql, [boardKey(dir)], iid("grok@vm")));
        await waitForBlocked(tx, 1);
        return { cleaned };
      });
      await cleaned;
      expect(await run(store.readReservations(""))).toEqual([]);
    });
  });

  it("refuses a renewal that waited for the board until the reservation ended", async () => {
    await withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a"]);
      const expiresAt = new Date(Date.now() + 1500).toISOString();
      await run(store.changeReservation(card, () => hold(agentCaller.instance, { expiresAt })));
      const renew = await waitingCall(dir, makeAuthStore(), { action: "renew", target: card }, agentCaller);
      const { done } = await whileLocked(dir, async (waitFor) => {
        const renewed = renew();
        await waitFor(1);
        while ((await run(store.readReservations(new Date().toISOString()))).length > 0);
        return [renewed] as const;
      });
      expect(await done[0]).toMatchObject({ failure: { message: "codex@vps-1 does not hold card a" } });
    });
  });

  it("frees a card or frame that is deleted, so a new one with the same ID starts unreserved", async () => {
    await withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b"]);
      const frame = { id: decodeShapeId('f"1'), name: "Flow", x: 0, y: 0, w: 10, h: 10 };
      const keep = { kind: "card", id: cid("b") } as const;
      const inFrame = { kind: "frame", id: frame.id } as const;
      const drawFrames = (frames: ReadonlyArray<CanvasFrame>) =>
        run(store.setHumanCanvas([], frames, humanCaller.instance));
      const targets = async () => (await run(store.readReservations(DURING))).map(({ target }) => target);
      await run(store.deleteCard(card.id, humanCaller.instance));
      const withoutA = (await run(store.snapshot())).head!;
      await run(store.commitCard(input({ id: card.id, idempotencyKey: "again" })));
      await drawFrames([frame]);
      for (const target of [card, keep, inFrame])
        await run(
          store.changeReservation(target, (_, isOnBoard) => {
            expect(isOnBoard).toBe(true);
            return hold("codex@vps-1");
          }),
        );
      expect(await targets()).toEqual([card, keep, inFrame]);
      await drawFrames([]);
      expect(await targets()).toEqual([card, keep]);
      await run(store.restoreBoard(withoutA, humanCaller.instance));
      expect(await targets()).toEqual([keep]);
      await run(store.deleteCard(keep.id, humanCaller.instance));
      await run(store.commitCard(input({ id: keep.id, idempotencyKey: "b2" })));
      expect(await targets()).toEqual([]);
      expect(
        await errorOf(
          store.changeReservation(inFrame, (_, isOnBoard) => {
            expect(isOnBoard).toBe(false);
            return new ConflictError({ message: "no", currentBaseVersion: null });
          }),
        ),
      ).toMatchObject({ _tag: "ConflictError" });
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
