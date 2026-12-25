import { boardKey } from "./database.ts";
import { Effect, Exit } from "effect";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { BoardStore, type BoardStoreShape, type MarkUpdate } from "../../ports/board-store.ts";
import type { EventBus } from "../../ports/events.ts";
import { annotateBoard } from "../../control/annotate.ts";
import { connectCards, drawCanvas, mutateCanvas, readAnnotations, setHumanCanvas } from "../../control/canvas.ts";
import { deleteCard, placeCard, sendTestCard, writeCard } from "../../control/cards.ts";
import type { SubmitFeedbackRequest } from "../../domain/api.ts";
import { baseVersionOf } from "../../domain/board-ids.ts";
import { validateTreeEdgeAdditions } from "../../domain/card-edges.ts";
import { NotFoundError } from "../../ports/errors.ts";
import { createMark } from "../../control/create-mark.ts";
import { ackMark, resolveMark, updateMark } from "../../control/marks.ts";
import { submitFeedback } from "../../control/submit-feedback.ts";
import { agentCaller, cid, iid, mid, makeMark, makeFakeEventBus, humanCaller } from "../../../test/fakes.ts";
import {
  agent,
  human,
  withTempBoard,
  run,
  open,
  openWithCards,
  messages,
  sql,
  input,
  markDraft,
  race,
  errorOf,
} from "../../../test/board-store.ts";
import { makeBoardStore } from "./store.ts";

describe("adapters/kyber/store marks and canvas", () => {
  it("assigns monotonic mark ids and saves marks with the next seq", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      expect(await run(store.nextMarkId())).toBe("m1");
      expect(await run(store.nextMarkId())).toBe("m2");
      const saved = await run(store.seedMark(markDraft("m1")));
      expect(saved.seq).toBe(1);
      const resolved = await run(store.seedMark({ ...markDraft("m1"), status: "resolved" }));
      expect(resolved.seq).toBe(2);
      expect(await run(store.getMark(mid("m1")))).toEqual(resolved);
      expect(await run(store.getMark(mid("m9")))).toBeNull();
      expect((await run(store.snapshot())).marks).toEqual([resolved]);

      const reopened = await open(dir);
      expect(await run(reopened.nextMarkId())).toBe("m3");
      expect(await run(reopened.getMark(mid("m1")))).toEqual(resolved);
    }));
  it("frees marks pinned to a removed object at their anchor in the removing commit, and survives reload", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.commitCard(input()));
      const ink = [{ id: "s1", kind: "rect", seed: 1, x1: 0, y1: 0, x2: 10, y2: 10 } as const];
      const frames = [{ id: "f1", name: "Group", x: 0, y: 0, w: 100, h: 80 }];
      await run(store.setHumanCanvas(ink, frames, human));
      const pinned = (id: string, kind: "shape" | "frame", refId: string) => ({
        ...markDraft(id),
        target: { cardId: null, x: 0, y: 0, w: 10, h: 10, ref: { kind, id: refId } },
        anchor: { x: 40, y: 5 },
      });
      await run(store.seedMark(pinned("m1", "shape", "s1")));
      const onFrame = await run(store.seedMark(pinned("m2", "frame", "f1")));
      const ghost = await run(store.seedMark(pinned("m3", "shape", "ghost")));
      await run(store.seedMark({ ...markDraft("m4"), anchor: { x: 70, y: 9 } }));

      expect(await run(store.setHumanCanvas([], frames, human))).toBe(7);
      const freed = { cardId: null, x: 40, y: 5, w: 0, h: 0 };
      expect(await run(store.getMark(mid("m1")))).toMatchObject({ seq: 7, target: freed });
      expect(await run(store.getMark(mid("m2")))).toEqual(onFrame);
      expect(await run(store.getMark(mid("m3")))).toEqual(ghost);

      expect(await run(store.deleteCard(cid("welcome"), human))).toEqual({ deleted: true, seq: 8 });
      const cardFreed = { cardId: null, x: 70, y: 9, w: 0, h: 0 };
      expect(await run(store.getMark(mid("m4")))).toMatchObject({ seq: 8, target: cardFreed });
      const marks = (await run((await open(dir)).snapshot())).marks;
      expect(marks.map((m) => [m.id, m.target])).toEqual([
        ["m1", freed],
        ["m2", onFrame.target],
        ["m3", ghost.target],
        ["m4", cardFreed],
      ]);
    }));
  it("rejects stale pins queued behind deletion and replays a detached mark without writing again", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["welcome"]);
      const bus = makeFakeEventBus();
      const { target, anchor, text } = markDraft("m1");
      const request = { target, anchor, text, idempotencyKey: "saved" };
      const create = createMark(request, humanCaller).pipe(
        Effect.provideService(BoardStore, store),
        Effect.provide(bus.layer),
      );
      const first = await run(create);
      const pin = { ...target, ref: { kind: "card", id: "welcome" } as const };
      const results = await race<unknown, unknown>(
        dir,
        [
          deleteCard(cid("welcome"), humanCaller),
          Effect.flip(createMark({ target, anchor, text }, humanCaller)),
          Effect.flip(updateMark(first.id, { target: pin, text: "lost" }, humanCaller)),
          store.createMark({ ...markDraft("m1"), ...request }),
        ],
        bus,
      );
      const missing = Exit.succeed(new NotFoundError({ message: "card welcome not found on the board." }));
      const detached = { id: first.id, seq: 3, text, target: { cardId: null, ...anchor, w: 0, h: 0 } };
      expect(results.slice(1)).toEqual([
        missing,
        missing,
        Exit.succeed({ mark: expect.objectContaining(detached), replayed: true }),
      ]);
      expect(await run(create)).toMatchObject(detached);
      expect(await run((await open(dir)).snapshot())).toMatchObject({ seq: 3, marks: [detached] });
      expect(bus.log.map((event) => event.type)).toEqual(["mark.created", "card.deleted"]);
      expect(await run(store.nextMarkId())).toBe("m2");
    }));

  it("keeps a sticky note's manual size across a reopen", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const saved = await run(store.seedMark({ ...markDraft("m1"), noteSize: { w: 340, h: 180 } }));
      const reopened = await open(dir);
      expect(await run(reopened.getMark(mid("m1")))).toEqual(saved);
      expect((await run(reopened.getMark(mid("m1"))))?.noteSize).toEqual({ w: 340, h: 180 });
    }));
  it("sets the palette and returns the new seq", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      expect((await run(store.snapshot())).palette).toBe("night");
      expect(await run(store.setPalette("light", human))).toBe(1);
      expect(await run(store.snapshot())).toMatchObject({ palette: "light", seq: 1 });
    }));
  it("seeds a fresh board with defaultPalette without overriding an existing palette", () =>
    withTempBoard(async (dir) => {
      const fresh = await run(makeBoardStore(sql, dir, "peach"));
      expect((await run(fresh.snapshot())).palette).toBe("peach");
      await run(fresh.commitCard(input()));
      const reopened = await run(makeBoardStore(sql, dir, "light"));
      expect((await run(reopened.snapshot())).palette).toBe("peach");
    }));
  it("connects and disconnects one edge per commit, skipping no-ops, and survives reload", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b", "c"]);
      const edge = { from: cid("a"), to: cid("b") };
      expect(await run(store.setEdge(edge, true, agent))).toEqual({ changed: true, edges: [edge], seq: 4 });
      expect(await run(store.setEdge(edge, true, agent))).toEqual({ changed: false, edges: [edge], seq: 4 });
      expect(await run(store.setEdge({ from: cid("a"), to: cid("c") }, false, agent))).toEqual({
        changed: false,
        edges: [edge],
        seq: 4,
      });
      expect((await run((await open(dir)).snapshot())).edges).toEqual([edge]);
      expect(await run(store.setEdge(edge, false, agent))).toEqual({ changed: true, edges: [], seq: 5 });
      expect((await messages(dir)).slice(0, -3)).toEqual(["disconnect a -> b", "connect a -> b"]);
    }));
  it("does not announce a missing edge when a different edge was just added", () =>
    withTempBoard(async (dir) => {
      await openWithCards(dir, ["a", "b", "c"]);
      const bus = makeFakeEventBus();
      const add = connectCards({ from: cid("a"), to: cid("b") }, agentCaller);
      const remove = connectCards({ from: cid("a"), to: cid("c"), action: "disconnect" }, agentCaller);
      const results = await race(dir, [add, remove], bus);
      expect(results.map((r) => r._tag)).toEqual(["Success", "Success"]);
      expect(bus.log).toMatchObject([{ type: "card.placed", cardId: "b", seq: 4 }]);
    }));
  it("restyles an edge in one commit and persists style, routing, color, and bend", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b", "c"]);
      const edge = { from: cid("a"), to: cid("b") };
      await run(store.setEdge(edge, true, agent));
      const styled = { ...edge, style: "sketchy", routing: "elbow", color: "#2f3cff" } as const;
      expect(await run(store.setEdge(styled, true, agent))).toEqual({ changed: true, edges: [styled], seq: 5 });
      const bent = { ...styled, routing: "curved", bend: { dx: 12, dy: -30 } } as const;
      expect(await run(store.setEdge(bent, true, human))).toEqual({ changed: true, edges: [bent], seq: 6 });
      expect((await run((await open(dir)).snapshot())).edges).toEqual([bent]);
      expect((await messages(dir)).slice(0, -3)).toEqual(["connect a -> b", "connect a -> b", "connect a -> b"]);
    }));
  it("keeps edges a tree between existing cards when agents change them together", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b", "c"]);
      const edge = (from: string, to: string) => ({ from: cid(from), to: cid(to) });
      const write = { kind: "md", content: "# a", baseVersion: baseVersionOf(input().content) } as const;
      const results = await race<unknown, unknown>(dir, [
        connectCards(edge("a", "b"), agentCaller),
        connectCards(edge("b", "a"), agentCaller),
        placeCard(cid("c"), { edges: [edge("b", "c")] }, agentCaller),
        writeCard(cid("a"), { ...write, edges: [edge("c", "a")], idempotencyKey: "cycle" }, agentCaller),
      ]);
      const { edges } = await run(store.snapshot());
      expect(validateTreeEdgeAdditions([], edges)).toBeNull();
      expect(results.map((result) => result._tag)).toContain("Failure");

      const child = edges[0]!;
      await run(store.setEdge(child, false, agent));
      await race<unknown, unknown>(dir, [deleteCard(child.from, humanCaller), connectCards(child, agentCaller)]);
      const left = await run(store.snapshot());
      const ids = left.cards.map((card) => card.id);
      expect(ids).toHaveLength(2);
      expect(left.edges.filter((e) => !ids.includes(e.from) || !ids.includes(e.to))).toEqual([]);
    }));
  it("checks the layout version under the Board lock across competing card and canvas retries", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["hero"]);
      const layoutGuard = { instance: humanCaller.instance, seq: 1 };
      const canvas = { layoutGuard, upsertFrames: [], upsertShapes: [], deleteShapeIds: [], deleteFrameIds: [] };
      const move = placeCard(cid("hero"), { x: 19, layoutGuard }, humanCaller);
      const draw = setHumanCanvas(canvas, humanCaller);
      const first = await race<unknown, unknown>(dir, [move, draw]);
      expect(first.map((exit) => exit._tag)).toEqual(["Success", "Failure"]);
      const second = await race<unknown, unknown>(dir, [
        setHumanCanvas({ ...canvas, layoutGuard: { ...layoutGuard, seq: 2 } }, humanCaller),
        move,
      ]);
      expect(second.map((exit) => exit._tag)).toEqual(["Success", "Failure"]);
      expect((await run(store.snapshot())).seq).toBe(3);
      expect((await run(store.getCard(cid("hero"))))?.frame).toMatchObject({ x: 19 });
    }));

  it("stores agent primitives in Postgres and defaults to none for older boards", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      expect((await run(store.snapshot())).agentPrimitives).toEqual([]);
      const rect = {
        id: "p1",
        kind: "rect",
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        color: "#2f3cff",
        author: agent,
      } as const;
      const draw = store.updateCanvas(() => Effect.succeed({ agentPrimitives: [rect] }), "canvas draw", agent);
      expect(await run(draw)).toEqual({ agentPrimitives: [rect], seq: 1 });
      expect((await run(store.snapshot())).agentPrimitives).toEqual([rect]);
      expect((await run((await open(dir)).snapshot())).agentPrimitives).toEqual([rect]);
      expect(await messages(dir)).toEqual(["canvas draw"]);
    }));
  it("keeps every agent's drawing when they edit the canvas together", () =>
    withTempBoard(async (dir) => {
      const rect = { kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 } as const;
      const primitive = { kind: "rect", x: 0, y: 0, w: 9, h: 9 } as const;
      const store = await open(dir);
      await run(store.commitCard(input()));
      const highlight = annotateBoard({ kind: "highlight", targets: [{ kind: "card", id: "welcome" }] }, agentCaller);
      const results = await race<unknown, unknown>(dir, [
        mutateCanvas({ upsertShapes: [{ id: "left", ...rect }] }, agentCaller),
        mutateCanvas({ upsertShapes: [{ id: "right", ...rect }] }, agentCaller),
        highlight,
        highlight,
        drawCanvas({ primitives: [{ id: "top", ...primitive }] }, agentCaller),
        drawCanvas({ primitives: [{ id: "bottom", ...primitive }] }, agentCaller),
        setHumanCanvas({ upsertShapes: [], upsertFrames: [], deleteShapeIds: [], deleteFrameIds: [] }, humanCaller),
      ]);
      expect(results.map((result) => result._tag)).toEqual(Array.from(results, () => "Success"));
      const board = await run(store.snapshot());
      expect((await messages(dir)).slice(0, 7).sort()).toEqual([
        "canvas",
        "canvas",
        "canvas",
        "canvas",
        "canvas",
        "canvas draw",
        "canvas draw",
      ]);
      const ids = board.canvasShapes.map((shape) => shape.id);
      expect(ids).toEqual(expect.arrayContaining(["left", "right"]));
      expect(ids.filter((id) => id.startsWith("an-"))).toHaveLength(2);
      expect(board.agentPrimitives.map((p) => p.id).toSorted()).toEqual(["bottom", "top"]);
    }));
  it("retains annotation membership across reopens and replaces the parts in one commit", () =>
    withTempBoard(async (dir) => {
      const bus = makeFakeEventBus();
      const on = <A, E>(store: BoardStoreShape, effect: Effect.Effect<A, E, BoardStore | EventBus>) =>
        run(effect.pipe(Effect.provideService(BoardStore, store), Effect.provide(bus.layer)));
      const first = await openWithCards(dir, ["a"]);
      const targets = [{ kind: "card", id: "a" }] as const;
      const id = "scope";
      await on(first, annotateBoard({ kind: "highlight", id, targets, title: "Title" }, agentCaller));
      const reopened = await open(dir);
      const around = await on(reopened, readAnnotations({ cardId: cid("a") }, agentCaller));
      expect(around.shapes.map((s) => s.id)).toEqual(["scope", "scope-label"]);
      await on(reopened, annotateBoard({ kind: "highlight", id, targets, shape: "frame" }, agentCaller));
      const board = await run((await open(dir)).snapshot());
      expect(board.seq).toBe(3);
      expect(board.canvasShapes).toEqual([]);
      expect(board.canvasFrames).toMatchObject([{ id, annotation: { id, kind: "highlight" } }]);
    }));
  it("saves nothing when a canvas edit fails", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const error = new NotFoundError({ message: "shape s1 not found" });
      expect(await errorOf(store.updateCanvas(() => Effect.fail(error), "canvas", agent))).toBe(error);
      expect((await run(store.snapshot())).seq).toBe(0);
    }));
  it("stores human canvas shapes and frames in Postgres and defaults to none for older boards", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      expect(await run(store.snapshot())).toMatchObject({ canvasShapes: [], canvasFrames: [] });
      const ink = [{ id: "t1", kind: "text", seed: 1, x: 0, y: 0, text: "Persist me", size: 20 } as const];
      const frames = [{ id: "f1", name: "Sprint 1", x: 0, y: 0, w: 100, h: 80 }];
      expect(await run(store.setHumanCanvas(ink, frames, human))).toBe(1);
      expect(await run(store.snapshot())).toMatchObject({ seq: 1, canvasShapes: ink, canvasFrames: frames });
      expect(await run((await open(dir)).snapshot())).toMatchObject({ canvasShapes: ink, canvasFrames: frames });
      expect(await messages(dir)).toEqual(["canvas"]);
    }));
  it("serves lock-free concurrent snapshots during an in-flight commit and reflects awaited writes immediately", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const ink = [{ id: "t1", kind: "text", seed: 1, x: 0, y: 0, text: "late", size: 20 } as const];
      const order: Array<string> = [];
      const write = store.setHumanCanvas(ink, [], human).pipe(Effect.tap(() => Effect.sync(() => order.push("write"))));
      const read = store.snapshot().pipe(Effect.tap(() => Effect.sync(() => order.push("read"))));
      // why: hold the row until the read finishes, so TCP connection startup cannot decide which operation wins.
      const { done, during } = await sql.begin(async (tx) => {
        await tx`select board from draugh_boards where board=${boardKey(dir)} for update`;
        const done = run(write);
        return { done, during: await run(read) };
      });
      const seq = await done;
      expect(order).toEqual(["read", "write"]);
      expect(during).toMatchObject({ seq: 0, canvasShapes: [] });
      expect(await run(store.snapshot())).toMatchObject({ seq, canvasShapes: ink });
    }));
  it("serializes concurrent writes into distinct seqs and commits", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const ids = ["a", "b", "c", "d", "e", "f"];
      const cards = await run(
        Effect.all(
          ids.map((id) => store.commitCard(input({ id: cid(id), idempotencyKey: id }))),
          { concurrency: "unbounded" },
        ),
      );
      expect(cards.map((c) => c.seq).toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(await messages(dir)).toHaveLength(6);
      expect((await run(store.snapshot())).seq).toBe(6);
    }));
  it("keeps every agent's reply when they ack one mark together", () =>
    withTempBoard(async (dir) => {
      const callers = ["codex@vps-1", "claude@mac", "pi@mac"].map((name) => ({ ...agentCaller, instance: iid(name) }));
      const stores = await Promise.all(callers.map(() => open(dir)));
      const bus = makeFakeEventBus();
      for (const id of ["m1", "m2", "m3", "m4"]) {
        await run(stores[0]!.seedMark(markDraft(id)));
        await Promise.all(
          callers.map((caller, i) =>
            run(
              ackMark(mid(id), { status: "seen" }, caller).pipe(
                Effect.provideService(BoardStore, stores[i]!),
                Effect.provide(bus.layer),
              ),
            ),
          ),
        );
        const saved = await run(stores[0]!.getMark(mid(id)));
        expect(saved?.replies.map((r) => r.instance).toSorted()).toEqual(["claude@mac", "codex@vps-1", "pi@mac"]);
      }
      expect(await messages(dir)).toHaveLength(16);
    }));
  it("keeps a reply, a resolve, and an edit that change one mark together", () =>
    withTempBoard(async (dir) => {
      const stores = await Promise.all([open(dir), open(dir), open(dir)]);
      const bus = makeFakeEventBus();
      const on = <A, E>(store: BoardStoreShape, effect: Effect.Effect<A, E, BoardStore | EventBus>) =>
        run(effect.pipe(Effect.provideService(BoardStore, store), Effect.provide(bus.layer)));
      for (const id of [mid("m1"), mid("m2"), mid("m3"), mid("m4")]) {
        await run(stores[0].seedMark(markDraft(id)));
        await Promise.all([
          on(stores[0], ackMark(id, { status: "seen" }, agentCaller)),
          on(stores[1], resolveMark(id, humanCaller)),
          on(stores[2], updateMark(id, { text: "looser" }, humanCaller)),
        ]);
        expect(await run(stores[0].getMark(id))).toMatchObject({
          status: "resolved",
          text: "looser",
          replies: [{ instance: agentCaller.instance, status: "seen" }],
        });
      }
    }));
  it("updates the latest mark, saves nothing for an unchanged one, and returns null for an unknown one", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.seedMark(markDraft("m1")));
      const other = await run(store.seedMark(markDraft("m2")));
      const mark = { ...markDraft("m1"), text: "looser", seq: 3 };
      const seen: unknown[] = [];
      const events = (update: MarkUpdate | null) => {
        seen.push(update);
        return null;
      };
      const edit = store.updateMark(mid("m1"), (latest) => ({ ...latest, text: "looser" }), events);
      expect(await run(edit)).toEqual({ mark, changed: true });
      expect(await run(store.updateMark(mid("m1"), (latest) => latest, events))).toEqual({ mark, changed: false });
      expect(await run(store.updateMark(mid("m9"), (latest) => latest, events))).toBeNull();
      expect(await run(store.snapshot())).toMatchObject({ seq: 3, marks: [other, mark] });
      expect(seen).toEqual([{ mark, changed: true }, { mark, changed: false }, null]);
      expect((await messages(dir))[0]).toBe("mark m1");
    }));
  it("replays reviews across restarts and scopes keys to the caller and payload", ({ onTestFinished }) =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const original = { idempotencyKey: "send" };
      const ids = [mid("m1")];
      const mark = await run(store.seedMark(markDraft("m1")));
      const at = "2026-01-15T12:00:00.000Z";
      const later = "2026-01-15T12:00:01.000Z";
      const saved = await run(store.submitMarks(ids, at, human, original));
      const receipt = { seq: 2, markIds: ids, submittedAt: at };
      expect(saved).toEqual({ ...receipt, marks: [mark], replayed: false });
      let markReads = 0;
      const db = postgres(process.env["DRAUGH_TEST_DATABASE_URL"]!, {
        debug: (_, query) => {
          if (query.includes("from draugh_marks")) markReads++;
        },
      });
      onTestFinished(() => db.end());
      const reopened = await run(makeBoardStore(db, dir));
      for (const picked of [ids, []]) {
        expect(await run(reopened.submitMarks(picked, later, human, original))).toEqual({ ...receipt, replayed: true });
      }
      expect(await run(reopened.submitMarks([], later, human, { idempotencyKey: "empty", message: "  " }))).toEqual({
        seq: 2,
        markIds: [],
        submittedAt: later,
        replayed: true,
      });
      expect(markReads).toBe(0);
      for (const change of [{ message: "updated" }, { markIds: ids }]) {
        expect(await run(Effect.flip(store.submitMarks(ids, later, human, { ...original, ...change })))).toMatchObject({
          _tag: "ConflictError",
          message: "Idempotency-Key reused with a different payload",
          currentBaseVersion: null,
        });
      }
      expect((await run(store.submitMarks(ids, later, agent, { ...original, markIds: ids }))).seq).toBe(3);
      const next = { ...original, idempotencyKey: "next", message: " text " };
      const pair = await Promise.all([store, reopened].map((s) => run(s.submitMarks([], later, human, next))));
      expect(pair.map((x) => x.seq)).toEqual([4, 4]);
      expect(pair.map((x) => x.replayed).sort()).toEqual([false, true]);
      expect(await messages(dir)).toHaveLength(4);
    }));

  it("returns the original receipt without publishing another event after a lost response", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const bus = makeFakeEventBus();
      await run(store.seedMark(markDraft("m1")));
      const send = submitFeedback({ idempotencyKey: "review-1" }, humanCaller).pipe(
        Effect.provideService(BoardStore, store),
        Effect.provide(bus.layer),
      );
      const saved = await run(send);
      expect(saved.markIds).toEqual(["m1"]);
      expect(await run(send)).toEqual(saved);
      expect(bus.log).toHaveLength(1);
    }));

  it("checks the committed review before validating resolved or missing marks", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const bus = makeFakeEventBus();
      const { id } = await run(store.seedMark(markDraft("m1")));
      const req = { markIds: [id], idempotencyKey: "review" };
      const send = (request: SubmitFeedbackRequest) =>
        submitFeedback(request, humanCaller).pipe(Effect.provideService(BoardStore, store), Effect.provide(bus.layer));
      const saved = await run(send(req));
      await run(resolveMark(id, humanCaller).pipe(Effect.provideService(BoardStore, store), Effect.provide(bus.layer)));
      expect(await run(send(req))).toEqual(saved);
      expect(await errorOf(send({ ...req, message: "changed" }))).toMatchObject({ _tag: "ConflictError" });
      expect(await errorOf(send({ ...req, markIds: [mid("m9")] }))).toMatchObject({ _tag: "ConflictError" });
      expect(await errorOf(send({ ...req, idempotencyKey: "fresh" }))).toMatchObject({ _tag: "BadRequestError" });
      expect(await errorOf(send({ markIds: [mid("m9")] }))).toMatchObject({ _tag: "NotFoundError" });
      expect(bus.log.map((event) => event.type)).toEqual(["review.submitted", "mark.resolved"]);
      expect((await run(store.snapshot())).seq).toBe(3);
      expect(await sql`select seq from draugh_events where board=${boardKey(dir)}`).toHaveLength(2);
    }));

  it("rechecks fresh sends when a mark resolves while waiting for the board lock", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const bus = makeFakeEventBus();
      const { id } = await run(store.seedMark(markDraft("m1")));
      const results = await race<unknown, unknown>(
        dir,
        [
          resolveMark(id, humanCaller),
          submitFeedback({ markIds: [id], idempotencyKey: "explicit" }, humanCaller).pipe(Effect.flip),
          submitFeedback({}, humanCaller),
        ],
        bus,
      );
      expect(results[1]).toEqual(Exit.succeed(expect.objectContaining({ _tag: "BadRequestError" })));
      expect(results[2]).toEqual(Exit.succeed({ seq: 2, submittedAt: expect.any(String), markIds: [], count: 0 }));
      expect(bus.log.map((event) => event.type)).toEqual(["mark.resolved"]);
      expect((await run(store.getMark(id)))?.submittedAt).toBeUndefined();
    }));

  it("sends current mark details without picking up marks added after the implicit send", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const bus = makeFakeEventBus();
      const { id } = await run(store.seedMark(markDraft("m1")));
      const results = await race<unknown, unknown>(
        dir,
        [
          store.updateMark(id, (mark) => ({ ...mark, text: "edited" })),
          store.seedMark(markDraft("m2")),
          submitFeedback({}, humanCaller),
        ],
        bus,
      );
      expect(results.every(Exit.isSuccess)).toBe(true);
      expect(bus.log).toMatchObject([{ markIds: [id], marks: [{ id, text: "edited" }] }]);
      expect((await run(store.getMark(mid("m2"))))?.submittedAt).toBeUndefined();
    }));

  it("hands each mark over once when two reviews are sent together", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.seedMark(markDraft("m1")));
      const bus = makeFakeEventBus();
      const send = (request: SubmitFeedbackRequest) => submitFeedback(request, humanCaller);
      const sent = (markIds: string[]) => Exit.succeed(expect.objectContaining({ markIds, count: markIds.length }));
      const reviews = [send({}), send({}), send({ idempotencyKey: "k" }), send({ message: "Also, shorter" })];
      expect(await race(dir, reviews, bus)).toEqual([sent(["m1"]), sent([]), sent([]), sent([])]);
      expect(bus.log).toMatchObject([
        { markIds: ["m1"], marks: [{ id: "m1" }], cardId: "welcome" },
        { markIds: [], marks: [], cardId: null, message: "Also, shorter" },
      ]);
      expect((await run(store.snapshot())).seq).toBe(3);
    }));

  it("always leaves the welcome card on the board after a connection check", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const claude = { ...agentCaller, instance: iid("claude@mac") };
      const welcome = (rev: number) => Exit.succeed(expect.objectContaining({ id: "welcome", rev }));
      const checks = [sendTestCard(agentCaller), sendTestCard(claude)];
      expect(await race(dir, checks)).toEqual([welcome(1), welcome(1)]);
      await run(store.deleteCard(cid("welcome"), human));
      expect(await race(dir, checks)).toEqual([welcome(2), welcome(2)]);
      expect(await run(store.getCard(cid("welcome")))).toMatchObject({ author: agent });
      expect(await messages(dir)).toEqual(["send test card", "delete welcome", "send test card"]);
    }));

  it("stamps submittedAt on selected marks in one transaction and reloads cleanly", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const { seq: _s1, ...m1 } = makeMark("m1", { author: human });
      const { seq: _s2, ...m2 } = makeMark("m2", { author: human });
      await run(store.seedMark(m1));
      await run(store.seedMark(m2));
      const { seq } = await run(store.submitMarks([mid("m1")], "2026-01-15T12:00:00.000Z", human, {}));
      expect(seq).toBe(3);
      expect((await run(store.getMark(mid("m1"))))?.submittedAt).toBe("2026-01-15T12:00:00.000Z");
      expect((await run(store.getMark(mid("m2"))))?.submittedAt).toBeUndefined();
      const reloaded = await open(dir);
      expect((await run(reloaded.getMark(mid("m1"))))?.submittedAt).toBe("2026-01-15T12:00:00.000Z");
      expect((await messages(dir))[0]).toBe("submit review (1)");
    }));

  it("frees marks pinned to removed edges and primitives and preserves canvas reorder + noop edits", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b"]);
      await run(store.setEdge({ from: cid("a"), to: cid("b") }, true, agent));
      const prim = { id: "p1", kind: "rect" as const, x: 0, y: 0, w: 30, h: 20, color: "#2f3cff", author: agent };
      await run(store.updateCanvas(() => Effect.succeed({ agentPrimitives: [prim] }), "draw", agent));

      await run(
        store.seedMark({
          ...markDraft("m1"),
          target: { cardId: null, x: 0, y: 0, w: 10, h: 10, ref: { kind: "edge", id: "a->b" } },
          anchor: { x: 15, y: 25 },
        }),
      );
      await run(
        store.seedMark({
          ...markDraft("m2"),
          target: { cardId: null, x: 0, y: 0, w: 10, h: 10, ref: { kind: "primitive", id: "p1" } },
          anchor: { x: 35, y: 45 },
        }),
      );
      const beforeDisconnect = (await run(store.snapshot())).head!;

      await run(store.setEdge({ from: cid("a"), to: cid("b") }, false, agent));
      expect((await run(store.getMark(mid("m1"))))?.target).toEqual({ cardId: null, x: 15, y: 25, w: 0, h: 0 });
      expect((await run(store.getMark(mid("m2"))))?.target.ref).toEqual({ kind: "primitive", id: "p1" });

      await run(store.updateCanvas(() => Effect.succeed({ agentPrimitives: [] }), "clear", agent));
      expect((await run(store.getMark(mid("m2"))))?.target).toEqual({ cardId: null, x: 35, y: 45, w: 0, h: 0 });

      await run(store.restoreBoard(beforeDisconnect, human));
      expect((await run(store.getMark(mid("m1"))))?.target.ref).toEqual({ kind: "edge", id: "a->b" });
      expect((await run(store.getMark(mid("m2"))))?.target.ref).toEqual({ kind: "primitive", id: "p1" });

      await run(store.placeCard(cid("b"), { edges: [] }, human));
      expect((await run(store.getMark(mid("m1"))))?.target).toEqual({ cardId: null, x: 15, y: 25, w: 0, h: 0 });

      const s1 = { id: "s1", kind: "text" as const, seed: 1, x: 0, y: 0, text: "a", size: 14 };
      const s2 = { id: "s2", kind: "text" as const, seed: 2, x: 10, y: 0, text: "b", size: 14 };
      const s3 = { id: "s3", kind: "text" as const, seed: 3, x: 20, y: 0, text: "c", size: 14 };
      await run(store.setHumanCanvas([s1, s2, s3], [], human));
      await run(store.setHumanCanvas([s1, s2, s3], [], human));
      await run(store.setHumanCanvas([s3, { ...s1, text: "a2" }], [], human));
      const reorderedSha = (await run(store.snapshot())).head!;
      expect((await run(store.snapshot())).canvasShapes).toEqual([s3, { ...s1, text: "a2" }]);
      await run(store.setHumanCanvas([], [], human));
      await run(store.restoreBoard(reorderedSha, human));
      expect((await run(store.snapshot())).canvasShapes).toEqual([s3, { ...s1, text: "a2" }]);
    }));
});
