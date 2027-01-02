import { createHash } from "node:crypto";
import { boardKey } from "./database.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { agentCaller, cid, humanCaller, makeFakeEventBus, mid } from "../../../test/fakes.ts";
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
  errorOf,
  race,
  markDraft,
} from "../../../test/board-store.ts";
import { deleteCard, editCard, forkCard, revertCard, writeCard } from "../../control/cards.ts";
import { BoardStore, type CommitCardInput } from "../../ports/board-store.ts";
import type { EventBus } from "../../ports/events.ts";
import { baseVersionOf, type BaseVersion } from "../../domain/board-ids.ts";
import type { Edge } from "../../domain/card-edges.ts";
import { instanceContent } from "../../domain/card-props.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "../../domain/limits.ts";
import { isValidSha } from "./history.ts";
import { makeBoardStore } from "./store.ts";
import { parseCatFileBatch } from "./import.ts";
import { decodeStoredCard } from "./records.ts";

describe("adapters/kyber/store", () => {
  it("commits all Hex notes once even when another human retries the same package", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["welcome"]);
      await run(store.createMark(markDraft("m1")));
      const req = { idempotencyKey: "capture", hex: { url: "/a/sheet.webp", notes: ["One", "Two"] } };
      const at = new Date().toISOString();
      const saved = await run(store.submitMarks([], at, human, req));
      expect(saved).toMatchObject({ markIds: ["m2", "m3"], replayed: false });
      const again = await run(store.submitMarks([], at, agent, req));
      expect(again).toMatchObject({ markIds: ["m2", "m3"], seq: saved.seq, replayed: true });
      expect(await sql`select author from draugh_submissions where board=${boardKey(dir)}`).toMatchObject([
        { author: "hex" },
      ]);
      const { cards, marks } = await run(store.snapshot());
      const card = cards.find((c) => c.kind === "image")!;
      expect(card.title).toBe("Hex annotation");
      const { x, y, w } = card.frame;
      expect(marks[0]?.submittedAt).toBeFalsy();
      expect(marks.slice(1)).toMatchObject([
        { text: "One", anchor: { x: x + w + 32, y } },
        { text: "Two", anchor: { x: x + w + 32, y: y + 104 } },
      ]);
      expect(await run(store.nextMarkId())).toBe("m4");
      expect(await messages(dir)).toEqual(["Hex annotation", "mark m1", "create welcome"]);
    }));
  it("uses no Git or loose files and leaves earlier configuration intact", () =>
    withTempBoard(async (dir) => {
      writeFileSync(join(dir, ".gitignore"), "custom");
      const store = await open(dir);
      await run(store.commitCard(input()));
      expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("custom");
      for (const path of [".git", "board.json", "idempotency.json", "cards"])
        expect(existsSync(join(dir, path))).toBe(false);
    }));
  it("keeps the agent trace outside Activity that survives reload and never moves seq", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.commitCard(input()));
      expect(await run(store.readTrace())).toEqual([]);
      const first = { kind: "prompt", title: "plan it" } as const;
      const second = { kind: "tool", title: "Bash ls", status: "ok" } as const;
      expect(await run(store.updateTrace((current) => [...current, first]))).toEqual([first]);
      expect(await run(store.updateTrace((current) => [...current, second]))).toEqual([first, second]);
      expect(await run(store.readTrace())).toEqual([first, second]);
      expect(existsSync(join(dir, "trace.json"))).toBe(false);
      expect((await run(store.snapshot())).seq).toBe(1);
      expect(await messages(dir)).toEqual(["create welcome"]);
      expect(await run((await open(dir)).readTrace())).toEqual([first, second]);
    }));
  it("rolls back failed trace updates and rejects an unreadable legacy trace", () =>
    withTempBoard(async (dir) => {
      mkdirSync(join(dir, "trace.json"));
      expect(await errorOf(makeBoardStore(sql, dir))).toMatchObject({ _tag: "InternalError" });
      rmSync(join(dir, "trace.json"), { recursive: true });
      const step = { kind: "prompt", title: "plan it" } as const;
      writeFileSync(join(dir, "trace.json"), JSON.stringify([step, { kind: "gone", title: "x" }]));
      const store = await open(dir);
      expect(
        await errorOf(
          store.updateTrace(() => {
            throw new Error("failed");
          }),
        ),
      ).toMatchObject({ _tag: "InternalError" });
      expect(await run(store.readTrace())).toEqual([step]);
    }));
  it("creates a card and reloads the exact body from Postgres", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const card = await run(store.commitCard(input()));
      expect(card).toMatchObject({ rev: 1, seq: 1, baseVersion: baseVersionOf("<main>v1</main>"), author: agent });
      const [row] = await sql<{ data: string }[]>`select data from draugh_cards where board=${boardKey(dir)}`;
      expect(decodeStoredCard(row!.data)).not.toHaveProperty("writeVersion");
      expect(card.frame).toEqual({ x: 0, y: 0, w: 640, h: 400, zIndex: 0, heightMode: "auto" });
      expect((await run(store.getCard(cid("welcome"))))?.content).toBe("<main>v1</main>");
      expect(await messages(dir)).toEqual(["create welcome"]);

      const snap = await run(store.snapshot());
      expect(snap.head).toMatch(/^[0-9a-f]{40}$/);
      expect(snap.seq).toBe(1);

      const reopened = await open(dir);
      expect(await run(reopened.getCard(cid("welcome")))).toEqual(card);
      expect((await run(reopened.snapshot())).head).toBe(snap.head);

      const kitted = await run(
        reopened.commitCard(
          input({
            content: '<ul class="tree"></ul>',
            baseVersion: card.baseVersion,
            kits: ["issues", "issues"],
            idempotencyKey: "k-kit",
          }),
        ),
      );
      expect(kitted.kits).toEqual(["issues"]);
      expect((await run((await open(dir)).getCard(cid("welcome"))))?.kits).toEqual(["issues"]);
    }));
  it("persists a kind's render hints, keeps them on updates that omit them, and preserves the body", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const meta = { language: "ts", lineStart: 7, cols: 80 } as const;
      const v1 = await run(store.commitCard(input({ kind: "code", content: "const a = 1;", meta })));
      expect(v1.meta).toEqual({ language: "ts", lineStart: 7 });
      expect((await run(store.getCard(cid("welcome"))))?.content).toBe("const a = 1;");
      const v2 = await run(
        store.commitCard(
          input({ kind: "code", content: "const a = 2;", baseVersion: v1.baseVersion, idempotencyKey: "k2" }),
        ),
      );
      expect(v2.meta).toEqual({ language: "ts", lineStart: 7 });
      expect((await run((await open(dir)).getCard(cid("welcome"))))?.meta).toEqual({ language: "ts", lineStart: 7 });
      const plain = await run(
        store.commitCard(input({ kind: "md", content: "# x", baseVersion: v2.baseVersion, idempotencyKey: "k3" })),
      );
      expect("meta" in plain).toBe(false);
    }));
  it("updates on a matching baseVersion and rejects stale or create-only writes with the current version", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const v1 = await run(store.commitCard(input()));
      const v2 = await run(
        store.commitCard(input({ content: "<main>v2</main>", baseVersion: v1.baseVersion, idempotencyKey: "k2" })),
      );
      expect(v2).toMatchObject({ rev: 2, seq: 2, content: "<main>v2</main>" });

      const stale = await errorOf(
        store.commitCard(input({ content: "<main>v3</main>", baseVersion: v1.baseVersion, idempotencyKey: "k3" })),
      );
      expect(stale).toMatchObject({
        _tag: "ConflictError",
        message: "stale baseVersion",
        currentBaseVersion: v2.baseVersion,
      });

      const createAgain = await errorOf(store.commitCard(input({ idempotencyKey: "k4" })));
      expect(createAgain).toMatchObject({ _tag: "ConflictError", currentBaseVersion: v2.baseVersion });

      const missing = await errorOf(
        store.commitCard(input({ id: cid("ghost"), baseVersion: v1.baseVersion, idempotencyKey: "k5" })),
      );
      expect(missing).toMatchObject({ _tag: "ConflictError", currentBaseVersion: null });
    }));
  it("versions resolved kits, kind and render hints independently of the body", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const initial = await run(store.commitCard(input()));
      const update = (baseVersion: BaseVersion, idempotencyKey: string, fields: Partial<CommitCardInput>) =>
        run(store.commitCard(input({ baseVersion, idempotencyKey, ...fields })));
      const kitted = await update(initial.baseVersion, "kit", { kits: ["slides"] });
      const cleared = await update(kitted.baseVersion, "clear", { kits: [] });
      const code = await update(cleared.baseVersion, "kind", { kind: "code" });
      const hinted = await update(code.baseVersion, "hint", { kind: "code", meta: { language: "ts" } });
      const unchanged = await update(hinted.baseVersion, "same", { kind: "code" });
      expect(new Set([initial, kitted, cleared, code, hinted].map((card) => card.baseVersion)).size).toBe(5);
      expect(unchanged.baseVersion).toBe(hinted.baseVersion);
      expect(await run(store.placeCard(initial.id, { x: 42 }, human))).toMatchObject({
        frame: { x: 42 },
        baseVersion: hinted.baseVersion,
      });
      expect(await errorOf(store.commitCard(input({ idempotencyKey: "hint" })))).toMatchObject({
        _tag: "ConflictError",
        currentBaseVersion: hinted.baseVersion,
      });
      expect(await sql`select version from draugh_bodies where board=${boardKey(dir)}`).toHaveLength(1);
    }));
  it("round trips NUL and an escaped lookalike as distinct retry keys and canvas ids", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const key = "a\u0000b";
      const other = "a\\u0000b";
      const write = input({ idempotencyKey: key });
      const first = await run(store.commitCard(write));
      const second = await run(
        store.commitCard(input({ baseVersion: first.baseVersion, content: "next", idempotencyKey: other })),
      );
      expect(second.rev).toBe(2);
      expect(await run(store.commitCard(write))).toEqual(first);
      const shape = { id: key, kind: "text" as const, seed: 1, x: 5, y: 6, text: "hi", size: 16 };
      await run(store.setHumanCanvas([shape, { ...shape, id: other }], [], human));
      const mark = {
        ...markDraft("m1"),
        idempotencyKey: key,
        target: { ...markDraft("m1").target, cardId: null, ref: { kind: "shape" as const, id: key } },
      };
      await run(store.createMark(mark));
      expect((await run(store.createMark(mark))).replayed).toBe(true);
      await run(store.setHumanCanvas([{ ...shape, id: other }], [], human));
      expect(await errorOf(store.createMark({ ...mark, idempotencyKey: other }))).toMatchObject({
        _tag: "NotFoundError",
        message: `shape ${key} not found on the board.`,
      });
      const snapshot = await run((await open(dir)).snapshot());
      expect(snapshot.canvasShapes).toEqual([{ ...shape, id: other }]);
      expect(snapshot.marks[0]?.target.ref).toBeUndefined();
    }));

  it("replays a repeated idempotency key and rejects the same key with a different payload", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const first = await run(store.commitCard(input()));
      expect(await run(store.commitCard(input()))).toEqual(first);
      expect((await run(store.snapshot())).seq).toBe(1);

      const mismatch = await errorOf(store.commitCard(input({ content: "<main>other</main>" })));
      expect(mismatch).toMatchObject({
        _tag: "ConflictError",
        message: "Idempotency-Key reused with a different payload",
        currentBaseVersion: first.baseVersion,
      });

      const otherAuthor = await errorOf(store.commitCard(input({ author: human })));
      expect(otherAuthor).toMatchObject({ _tag: "ConflictError", message: "card already exists" });

      const reopened = await open(dir);
      expect(await run(reopened.commitCard(input()))).toEqual(first);

      const v2 = await run(
        reopened.commitCard(
          input({ content: "<main>v2</main>", baseVersion: first.baseVersion, idempotencyKey: "k-v2" }),
        ),
      );
      expect(v2.content).toBe("<main>v2</main>");
      expect(await run(reopened.commitCard(input()))).toEqual(first);
    }));
  it("lands a frameless create at its placement and replays it even when a retry brings a different placement", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const placement = { x: 680, y: 0, w: 640, h: 160, zIndex: 0, heightMode: "auto" as const };
      const first = await run(store.commitCard(input({ placement: () => placement })));
      expect(first.frame).toEqual(placement);
      expect(await run(store.commitCard(input({ placement: () => ({ ...placement, x: 1400 }) })))).toEqual(first);
      const revised = await run(
        store.commitCard(input({ content: "<main>v2</main>", baseVersion: first.baseVersion, idempotencyKey: "k2" })),
      );
      expect(revised.frame).toEqual(placement);
    }));
  it("gives cards that agents create together their own spots", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["parent"]);
      const create = (id: string, edges: ReadonlyArray<Edge> = []) =>
        writeCard(cid(id), { kind: "md", content: "# x", baseVersion: null, edges, idempotencyKey: id }, agentCaller);
      const fork = (key: string) => forkCard({ sourceId: cid("parent"), idempotencyKey: key }, agentCaller);
      await race<unknown, unknown>(dir, [
        create("a"),
        create("b"),
        create("c", [{ from: cid("parent"), to: cid("c") }]),
        fork("f1"),
        fork("f2"),
        create("d"),
        create("e"),
      ]);
      const frames = (await run(store.snapshot())).cards.map((card) => card.frame);
      expect(frames).toHaveLength(8);
      const overlapping = frames.filter((a) =>
        frames.some((b) => a !== b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h),
      );
      expect(overlapping).toEqual([]);
    }));
  it("announces each commit once when requests arrive twice together", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a"]);
      const first = (await run(store.history(cid("a"), 1)))![0]!;
      const write = writeCard(
        cid("a"),
        { kind: "html", content: "edited", baseVersion: first.baseVersion, idempotencyKey: "edit" },
        agentCaller,
      );
      const fork = forkCard({ sourceId: cid("a"), idempotencyKey: "fork" }, agentCaller);
      const revert = revertCard({ cardId: cid("a"), targetSha: first.sha, idempotencyKey: "revert" }, agentCaller);
      const bus = makeFakeEventBus();
      const results = await race<unknown, unknown>(dir, [write, write, fork, fork, revert, revert], bus);
      expect(results.map((r) => r._tag)).toEqual(Array(6).fill("Success"));
      expect(bus.log.map((e) => e.seq).sort()).toEqual([2, 3, 4]);
    }));
  it("checks text under lock and replays the original edit after another write and deletion", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const first = await run(store.commitCard(input({ kits: ["slides"] })));
      const bus = makeFakeEventBus();
      const on = <A, E>(effect: Effect.Effect<A, E, BoardStore | EventBus>) =>
        run(effect.pipe(Effect.provideService(BoardStore, store), Effect.provide(bus.layer)));
      const req = {
        kind: "html",
        baseVersion: first.baseVersion,
        content: { oldText: "v1", newText: "$&" },
        idempotencyKey: "replace",
      } as const;
      const change = editCard(first.id, req, agentCaller);
      const saved = await on(change);
      expect(saved).toMatchObject({
        content: "<main>$&</main>",
        view: { rev: 2, frame: first.frame, title: "Welcome" },
      });
      expect(await run(store.getCard(first.id))).toMatchObject({ kits: ["slides"] });
      const rows = await sql<{ fingerprint: string }[]>`
        select fingerprint from draugh_idempotency where board=${boardKey(dir)}`;
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(["edit", { sourceId: first.id, ...req }]))
        .digest("hex");
      expect(rows.map((r) => r.fingerprint)).toContain(fingerprint);
      const stale = editCard(first.id, { ...req, idempotencyKey: "new" }, agentCaller);
      expect(await on(Effect.flip(stale))).toMatchObject({
        _tag: "ConflictError",
        message: "stale baseVersion",
        currentBaseVersion: saved.view.baseVersion,
      });
      await run(
        store.commitCard(input({ content: "later", baseVersion: saved.view.baseVersion, idempotencyKey: "later" })),
      );
      expect(await on(change)).toEqual(saved);
      await run(store.deleteCard(first.id, human));
      expect(await on(change)).toEqual(saved);
      expect(await run(store.getCard(first.id))).toBeNull();
      expect(bus.log.map((e) => e.type)).toEqual(["card.written"]);
    }));
  it("indexes an instance's component from its content through a reload and a rewrite", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const content = instanceContent({ source: "button", values: {} });
      const first = await run(store.commitCard(input({ id: cid("copy"), kind: "html", content })));
      const saved = async () => (await run((await open(dir)).snapshot())).cards.find((card) => card.id === "copy");
      expect(await saved()).toMatchObject({ component: "button" });
      const rewrite = { id: cid("copy"), kind: "html", content: "<p>own</p>", idempotencyKey: "own" } as const;
      await run(store.commitCard(input({ ...rewrite, baseVersion: first.baseVersion })));
      expect(await saved()).not.toHaveProperty("component");
    }));

  it("replays a write that was saved as one card rather than a list", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const first = await run(store.commitCard(input()));
      const one =
        await sql`update draugh_idempotency set card=(card::json->0)::text where board=${boardKey(dir)} returning card`;
      expect(one[0]?.["card"]).toMatch(/^\{/);
      expect(await run(store.commitCard(input()))).toEqual(first);
    }));

  it("replays a write, fork, and revert after the cards they read changed or went away", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a"]);
      const on = <A, E>(effect: Effect.Effect<A, E, BoardStore | EventBus>) =>
        run(effect.pipe(Effect.provideService(BoardStore, store), Effect.provide(makeFakeEventBus().layer)));
      const edit = (content: string, baseVersion: BaseVersion | null, key: string, title?: string) =>
        writeCard(
          cid("a"),
          { kind: "html", content, baseVersion, idempotencyKey: key, ...(title === undefined ? {} : { title }) },
          agentCaller,
        );
      const first = (await run(store.history(cid("a"), 1)))![0]!;
      const write = edit("<main>v2</main>", first.baseVersion, "write");
      const fork = forkCard({ sourceId: cid("a"), idempotencyKey: "fork" }, agentCaller);
      const revert = revertCard({ cardId: cid("a"), targetSha: first.sha, idempotencyKey: "revert" }, agentCaller);
      const saved = [await on(write), await on(fork), await on(revert)];
      const rows = await sql<{ fingerprint: string }[]>`
        select fingerprint from draugh_idempotency where board=${boardKey(dir)}`;
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(["fork", { sourceId: "a", idempotencyKey: "fork" }]))
        .digest("hex");
      expect(rows.map((r) => r.fingerprint)).toContain(fingerprint);
      await on(edit("<main>v3</main>", saved[2]!.baseVersion, "later", "Renamed"));
      expect([await on(write), await on(fork), await on(revert)]).toEqual(saved);
      await on(deleteCard(cid("a"), humanCaller));
      const missing = forkCard({ sourceId: cid("a"), idempotencyKey: "fresh" }, agentCaller);
      expect(await on(Effect.flip(missing))).toMatchObject({ _tag: "NotFoundError" });
      expect([await on(write), await on(fork), await on(revert)]).toEqual(saved);
      expect((await run(store.snapshot())).cards.map((card) => card.id)).toEqual([saved[1]!.id]);
    }));
  it("keeps a rename when another agent edits the card without a title", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a"]);
      const { content, baseVersion } = (await run(store.getCard(cid("a"))))!;
      const write = { kind: "html", baseVersion } as const;
      const results = await race(dir, [
        writeCard(cid("a"), { ...write, content, title: "Renamed", idempotencyKey: "rename" }, agentCaller),
        writeCard(cid("a"), { ...write, content: "<main>v2</main>", idempotencyKey: "edit" }, agentCaller),
      ]);
      expect(results.map((result) => result._tag)).toEqual(["Success", "Failure"]);
      expect(await run(store.getCard(cid("a")))).toMatchObject({ title: "Renamed", content });
    }));
  it("places a card: merges the frame, replaces inbound edges, bumps seq, and keeps rev", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.commitCard(input()));
      await run(store.commitCard(input({ id: cid("notes"), idempotencyKey: "k2" })));
      const placed = await run(
        store.placeCard(
          cid("welcome"),
          { x: 40, zIndex: 3, edges: [{ from: cid("notes"), to: cid("welcome") }] },
          human,
        ),
      );
      expect(placed).toMatchObject({ rev: 1, seq: 3, author: human });
      expect(placed).not.toHaveProperty("content");
      expect(placed?.frame).toEqual({ x: 40, y: 0, w: 640, h: 400, zIndex: 3, heightMode: "auto" });
      expect((await run(store.snapshot())).edges).toEqual([{ from: "notes", to: "welcome" }]);

      const cycle = { from: cid("welcome"), to: cid("notes") };
      expect(await errorOf(store.placeCard(cid("notes"), { edges: [cycle] }, human))).toMatchObject({
        _tag: "BadRequestError",
      });

      const styled = { from: cid("notes"), to: cid("welcome"), style: "sketchy", bend: { dx: 5, dy: 6 } } as const;
      await run(store.placeCard(cid("welcome"), { edges: [styled] }, human));
      expect((await run(store.snapshot())).edges).toEqual([styled]);

      await run(store.commitCard(input({ id: cid("third"), idempotencyKey: "k3" })));
      const replacement = { from: cid("third"), to: cid("welcome") };
      await run(store.placeCard(cid("welcome"), { edges: [replacement] }, human));
      expect((await run(store.snapshot())).edges).toEqual([replacement]);

      await run(store.placeCard(cid("welcome"), { edges: [] }, human));
      expect((await run(store.snapshot())).edges).toEqual([]);
      expect(await run(store.placeCard(cid("ghost"), { x: 1 }, human))).toBeNull();
    }));
  it("restyles an already-listed edge sent with another card's write instead of duplicating it", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const edge = { from: cid("welcome"), to: cid("notes") };
      await run(store.commitCard(input()));
      await run(store.commitCard(input({ id: cid("notes"), idempotencyKey: "k2", edges: [edge] })));
      await run(store.commitCard(input({ id: cid("third"), idempotencyKey: "k3", edges: [edge, edge] })));
      await run(store.placeCard(cid("welcome"), { edges: [{ ...edge, style: "sketchy" }] }, human));
      expect((await run(store.snapshot())).edges).toEqual([{ ...edge, style: "sketchy" }]);
    }));

  it("locks the height when a place patches h without a heightMode", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.commitCard(input()));
      expect((await run(store.placeCard(cid("welcome"), { h: 500 }, human)))?.frame).toMatchObject({
        h: 500,
        heightMode: "fixed",
      });
      expect((await run(store.placeCard(cid("welcome"), { h: 520, heightMode: "auto" }, human)))?.frame).toMatchObject({
        h: 520,
        heightMode: "auto",
      });
    }));
  it("syncs autofit heights without an Activity entry, and the next commit folds them in", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(
        store.commitCard(input({ kind: "md", frame: { x: 0, y: 0, w: 560, h: 202, zIndex: 0, heightMode: "auto" } })),
      );
      await run(store.commitCard(input({ id: cid("pinned"), idempotencyKey: "k2" })));
      await run(store.placeCard(cid("pinned"), { h: 300 }, human));
      const commits = (await messages(dir)).length;

      expect(await run(store.syncAutoFitHeight(cid("welcome"), 203))).toMatchObject({
        changed: false,
        card: { frame: { h: 202 } },
      });
      expect(await run(store.syncAutoFitHeight(cid("welcome"), undefined))).toMatchObject({ changed: false });
      expect(await run(store.syncAutoFitHeight(cid("pinned"), 900))).toMatchObject({
        changed: false,
        card: { frame: { h: 300 } },
      });
      expect(await run(store.syncAutoFitHeight(cid("ghost"), 300))).toBeNull();

      const grown = await run(store.syncAutoFitHeight(cid("welcome"), 2000));
      expect(grown).toMatchObject({
        changed: true,
        card: { seq: 4, author: agent, frame: { h: 880, heightMode: "auto" } },
      });
      expect(grown?.card).not.toHaveProperty("content");
      expect((await run(store.syncAutoFitHeight(cid("welcome"), 876)))?.card.frame.h).toBe(876);
      expect((await run(store.snapshot())).cards.find((c) => c.id === "welcome")?.frame.h).toBe(876);
      expect(await messages(dir)).toHaveLength(commits);
      expect(await run((await open(dir)).snapshot())).toMatchObject({ seq: 5 });

      const reopened = await open(dir);
      expect((await run(reopened.getCard(cid("welcome"))))?.frame.h).toBe(876);
      await run(reopened.placeCard(cid("pinned"), { x: 5 }, human));
      const headSha = (await run(reopened.snapshot())).head!;
      await run(reopened.placeCard(cid("welcome"), { h: 300 }, human));
      expect((await run(reopened.getCard(cid("welcome"))))?.frame.h).toBe(300);
      await run(reopened.restoreBoard(headSha, human));
      expect((await run(reopened.getCard(cid("welcome"))))?.frame.h).toBe(876);
    }));
  it("rolls back autofit on a database constraint failure", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(
        store.commitCard(input({ kind: "md", frame: { x: 0, y: 0, w: 560, h: 200, zIndex: 0, heightMode: "auto" } })),
      );
      await sql`insert into draugh_events(board,seq,event) values(${boardKey(dir)},2,'{}')`;
      const placed = (_: unknown, seq: number) =>
        ({ seq, type: "card.placed", instance: human, at: "", cardId: cid("welcome"), markId: null }) as const;
      expect(await errorOf(store.syncAutoFitHeight(cid("welcome"), 400, placed))).toMatchObject({
        _tag: "InternalError",
      });
      const [row] = await sql<{ data: string }[]>`
        select data from draugh_cards where board=${boardKey(dir)} and id='welcome'`;
      expect(decodeStoredCard(row!.data).frame.h).toBe(200);
    }));
  it("rejects unsafe revision lookups and incomplete bodies", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const card = await run(store.commitCard(input()));
      expect(await run(store.contentAt(card.id, "%"))).toBeNull();
      expect(await run(store.restoreBoard("", human))).toBeNull();
      await sql`delete from draugh_bodies where board=${boardKey(dir)}`;
      expect(await errorOf((await open(dir)).snapshot())).toMatchObject({
        message: "Board database operation failed",
        cause: { message: "Missing card body" },
      });
    }));
  it("validates SHA prefixes and caps idempotency entries", () =>
    withTempBoard(async (dir) => {
      expect(isValidSha("abcdef1")).toBe(true);
      expect(isValidSha("0123456789abcdef0123456789abcdef01234567")).toBe(true);
      for (const bad of [
        "abcdef",
        "0123456789abcdef0123456789abcdef012345678",
        "--format=%H",
        "-n1",
        "HEAD",
        "ABCDEF1",
        "abcdef1:board.json",
      ]) {
        expect(isValidSha(bad), bad).toBe(false);
      }

      const store = await open(dir);
      const first = await run(store.commitCard(input({ idempotencyKey: "slot_0" })));
      const key = boardKey(dir);
      const seeded = Array.from({ length: MAX_IDEMPOTENCY_ENTRIES - 1 }, (_, i) => ({
        board: key,
        author: agent,
        key: `slot_${i + 1}`,
        fingerprint: `fp_${i + 1}`,
        sha: "abcdef1",
        card: JSON.stringify({
          id: first.id,
          kind: first.kind,
          title: first.title,
          frame: first.frame,
          baseVersion: first.baseVersion,
          rev: first.rev,
          seq: first.seq,
          author: first.author,
          updatedAt: first.updatedAt,
        }),
      }));
      await sql`insert into draugh_idempotency ${sql(seeded)}`;
      expect(await sql`select key from draugh_idempotency where board=${key}`).toHaveLength(MAX_IDEMPOTENCY_ENTRIES);

      await run(
        store.commitCard(
          input({ content: "<main>v2</main>", baseVersion: first.baseVersion, idempotencyKey: "slot_overflow" }),
        ),
      );
      const remaining = await sql<{ key: string }[]>`
        select key from draugh_idempotency where board=${key} order by ordinal asc`;
      expect(remaining).toHaveLength(MAX_IDEMPOTENCY_ENTRIES);
      expect(remaining[0]?.key).toBe("slot_1");
      expect(remaining.at(-1)?.key).toBe("slot_overflow");
    }));

  it("rejects loose card symlinks during migration and never writes through them", () =>
    withTempBoard((outside) =>
      withTempBoard(async (dir) => {
        const { content, ...card } = await run((await open(outside)).commitCard(input()));
        const state = { seq: 1, palette: "night", markCounter: 0, cards: [card], marks: [], edges: [] };
        writeFileSync(join(dir, "board.json"), JSON.stringify(state));
        mkdirSync(join(dir, "cards"));
        writeFileSync(join(dir, "local.html"), content);
        symlinkSync(join(dir, "local.html"), join(dir, "cards", "welcome.html"));
        expect(await errorOf(makeBoardStore(sql, dir))).toMatchObject({
          _tag: "InternalError",
          cause: { message: "Invalid board symlink" },
        });
        rmSync(join(dir, "cards"), { recursive: true });
        writeFileSync(join(outside, "welcome.html"), content);
        symlinkSync(outside, join(dir, "cards"));
        expect(await errorOf(makeBoardStore(sql, dir))).toMatchObject({ _tag: "InternalError" });
        rmSync(join(dir, "board.json"));
        await run((await open(dir)).commitCard(input({ id: cid("second") })));
        expect(existsSync(join(outside, "second.html"))).toBe(false);
      }),
    ));
  it("parses git cat-file --batch blob output and rejects malformed or missing entries", () => {
    const body1 = "hello 🌍";
    const body2 = "";
    const batch = Buffer.concat([
      Buffer.from(`aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa blob ${Buffer.byteLength(body1)}\n`, "utf8"),
      Buffer.from(body1, "utf8"),
      Buffer.from("\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb blob 0\n\n", "utf8"),
    ]);
    expect(parseCatFileBatch(batch, 2)).toEqual([body1, body2]);
    expect(parseCatFileBatch(batch, 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("deadbeef missing\n"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa tree 5\n12345\n"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaa blob 0X"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaa blob 3\nabc"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaa blob 3\nabc!"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaa blob 3\nabc\n"), 1)).toEqual(["abc"]);
    expect(parseCatFileBatch(Buffer.from("aaa blob -1\n"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa blob -1\n\n"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa blob 999\nabc\n"), 1)).toBeNull();
    expect(parseCatFileBatch(Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa blob nope\n\n"), 1)).toBeNull();
  });

  it("allocates mark ids and saves marks atomically in createMark", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const { mark: created, replayed } = await run(
        store.createMark({
          author: human,
          authorKind: "human",
          status: "open",
          text: "atomic note",
          target: { cardId: null, x: 0, y: 0, w: 0, h: 0 },
          anchor: { x: 10, y: 20 },
          strokes: [],
          shapes: [],
          replies: [],
          createdAt: "2026-01-15T10:00:00.000Z",
          resolvedAt: null,
        }),
      );
      expect(replayed).toBe(false);
      expect(created).toMatchObject({ id: "m1", seq: 1, text: "atomic note" });
      expect(await run(store.nextMarkId())).toBe("m2");
      const reopened = await open(dir);
      expect(await run(reopened.getMark(created.id))).toEqual(created);
      expect(await run(reopened.nextMarkId())).toBe("m3");
    }));

  it("shows a board that another process deleted and made again", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["old"]);
      expect(await run(store.snapshot())).toMatchObject({ seq: 1, cards: [{ id: "old" }] });
      await sql`delete from draugh_boards where board=${boardKey(dir)}`;
      await openWithCards(dir, ["new"]);
      expect(await run(store.snapshot())).toMatchObject({ seq: 1, cards: [{ id: "new" }] });
    }));

  it("reads current marks across writers and rejects a deleted Board", () =>
    withTempBoard(async (dir) => {
      const reader = await open(dir);
      const writer = await open(dir);
      expect(await run(reader.readMarks())).toEqual([]);
      const mark = await run(writer.seedMark({ ...markDraft("m1"), text: "Edit → here" }));
      expect(await run(reader.readMarks())).toEqual([mark]);
      await sql`delete from draugh_boards where board=${boardKey(dir)}`;
      expect(await errorOf(reader.readMarks())).toMatchObject({
        _tag: "InternalError",
        cause: new Error("Board deleted"),
      });
    }));

  it("makes one mark per author and key, also after a restart and an edit", () =>
    withTempBoard(async (dir) => {
      const unkeyed = markDraft("m1");
      const draft = { ...unkeyed, idempotencyKey: "local-1" };
      const { mark } = await run((await openWithCards(dir, ["welcome"])).createMark(draft));
      const store = await open(dir);
      const edited = await run(store.seedMark({ ...mark, text: "edited" }));
      expect(await run(store.createMark(draft))).toEqual({ mark: edited, replayed: true });
      const others = [{ ...draft, author: agent }, { ...draft, idempotencyKey: "local-2" }, unkeyed, unkeyed];
      for (const other of others) expect((await run(store.createMark(other))).replayed).toBe(false);
      expect((await run(store.snapshot())).marks.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    }));

  it("restores empty snapshots and reuses immutable bodies on restoreBoard", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.setPalette("light", human));
      const emptySha = (await run(store.boardHistory(1)))[0]?.sha ?? "";
      const v1 = await run(store.commitCard(input({ id: cid("keep"), idempotencyKey: "k-keep" })));
      await run(store.commitCard(input({ id: cid("drop"), idempotencyKey: "k-drop" })));
      const twoCardsSha = (await run(store.boardHistory(1)))[0]?.sha ?? "";
      await run(store.commitCard(input({ id: cid("extra"), idempotencyKey: "k-extra" })));

      expect(await run(store.restoreBoard(twoCardsSha, human))).toMatchObject({ restoredFrom: twoCardsSha });
      expect((await run(store.snapshot())).cards).toHaveLength(2);
      expect(await run(store.getCard(v1.id))).toEqual(v1);
      expect(await run(store.restoreBoard(emptySha, human))).toMatchObject({ restoredFrom: emptySha });
      expect((await run(store.snapshot())).cards).toEqual([]);
      expect(await sql`select version from draugh_bodies where board=${boardKey(dir)}`).toHaveLength(1);
      await sql`delete from draugh_bodies where board=${boardKey(dir)}`;
      expect(await errorOf(store.restoreBoard(twoCardsSha, human))).toMatchObject({ _tag: "InternalError" });
      expect((await run(store.snapshot())).cards).toEqual([]);
    }));

  it("reports null currentBaseVersion on idempotency conflict after card deletion and fails reads on a deleted board", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const first = await run(store.commitCard(input()));
      await run(store.deleteCard(first.id, human));
      expect(await errorOf(store.commitCard(input({ content: "<main>diff</main>" })))).toMatchObject({
        _tag: "ConflictError",
        message: "Idempotency-Key reused with a different payload",
        currentBaseVersion: null,
      });

      await sql`delete from draugh_boards where board=${boardKey(dir)}`;
      expect(await errorOf(store.getCard(first.id))).toMatchObject({ _tag: "InternalError" });
      expect(await errorOf(store.getMark(mid("m1")))).toMatchObject({ _tag: "InternalError" });
      expect(await errorOf(store.history(first.id, 5))).toMatchObject({ _tag: "InternalError" });
      expect(await errorOf(store.contentAt(first.id, "abcdef1"))).toMatchObject({ _tag: "InternalError" });
    }));
});
