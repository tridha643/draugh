import { Effect } from "effect";
import { boardKey } from "./database.ts";
import { decodeHistoryDelta } from "./records.ts";
import { describe, expect, it } from "vitest";
import type { CardId } from "../../domain/board-ids.ts";
import { cid, mid } from "../../../test/fakes.ts";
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
  errorOf,
} from "../../../test/board-store.ts";

describe("adapters/kyber/store history", () => {
  it("deletes a card: removes the card, and every touching edge in one commit, then survives reload", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.commitCard(input()));
      await run(store.commitCard(input({ id: cid("notes"), kind: "md", idempotencyKey: "k2" })));
      await run(store.commitCard(input({ id: cid("other"), idempotencyKey: "k3" })));
      const kept = [{ from: cid("welcome"), to: cid("kept") }];
      await run(store.commitCard(input({ id: cid("kept"), edges: kept, idempotencyKey: "k4" })));
      await run(store.placeCard(cid("other"), { edges: [{ from: cid("notes"), to: cid("other") }] }, human));
      await run(store.placeCard(cid("notes"), { edges: [{ from: cid("welcome"), to: cid("notes") }] }, human));
      expect(await run(store.history(cid("notes"), 5))).toHaveLength(1);

      expect(await run(store.deleteCard(cid("notes"), human))).toEqual({ deleted: true, seq: 7 });
      expect((await run(store.boardHistory(1)))[0]).toMatchObject({ message: "delete notes", author: human });
      const snap = await run(store.snapshot());
      expect(snap.seq).toBe(7);
      expect(snap.cards.map((c) => c.id).toSorted()).toEqual(["kept", "other", "welcome"]);
      expect(snap.edges).toEqual(kept);
      expect(await run(store.getCard(cid("notes")))).toBeNull();
      expect(await run(store.history(cid("notes"), 5))).toBeNull();

      expect(await run(store.deleteCard(cid("notes"), human))).toEqual({ deleted: false, seq: 7 });
      const reopened = await open(dir);
      expect((await run(reopened.snapshot())).cards.map((c) => c.id).toSorted()).toEqual(["kept", "other", "welcome"]);
      expect(await run(reopened.commitCard(input({ id: cid("notes"), idempotencyKey: "k9" })))).toMatchObject({
        rev: 2,
      });
      expect(await run(reopened.history(cid("notes"), 5))).toMatchObject([{ rev: 2 }]);
    }));
  it("keeps both incarnations of a Card addressable after deletion and recreation", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const first = await run(store.commitCard(input()));
      const original = (await run(store.snapshot())).head!;
      await run(store.deleteCard(first.id, human));
      const request = input({ content: "replacement", idempotencyKey: "again" });
      const next = await run(store.commitCard(request));
      expect(next.rev).toBe(2);
      expect(await run(store.commitCard(request))).toEqual(next);
      expect(await run(store.history(first.id, 5))).toMatchObject([
        { rev: 2, label: "v2", baseVersion: next.baseVersion },
        { rev: 1, label: "v1", sha: original },
      ]);
      expect(await run(store.contentAt(first.id, original))).toBe(first.content);
    }));
  it("rejects edits based on a deleted Card when its replacement has the same body", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const first = await run(store.commitCard(input()));
      await run(store.deleteCard(first.id, human));
      const replacement = await run(store.commitCard(input({ title: "Replacement", idempotencyKey: "again" })));
      const stale = input({ title: "Stale", baseVersion: first.baseVersion, idempotencyKey: "edit" });
      expect(await errorOf(store.commitCard(stale))).toMatchObject({
        _tag: "ConflictError",
        currentBaseVersion: replacement.baseVersion,
      });
      expect(await run((await open(dir)).getCard(first.id))).toEqual(replacement);
    }));
  it("lists history newest first with v-labels, SHAs, authors, and baseVersions", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const v1 = await run(store.commitCard(input()));
      const v2 = await run(
        store.commitCard(
          input({
            content: "<main>v2</main>",
            baseVersion: v1.baseVersion,
            idempotencyKey: "k2",
            author: human,
            message: "line\none",
          }),
        ),
      );
      const revisions = await run(store.history(cid("welcome"), 10));
      expect(revisions?.map((r) => [r.label, r.rev, r.author, r.message, r.baseVersion])).toEqual([
        ["v2", 2, human, "line one", v2.baseVersion],
        ["v1", 1, agent, "create welcome", v1.baseVersion],
      ]);
      expect(revisions?.[0]?.sha).toBe((await run(store.snapshot())).head);
      expect(revisions?.[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(await run(store.history(cid("welcome"), 1))).toHaveLength(1);
      expect(await run(store.history(cid("ghost"), 10))).toBeNull();
    }));
  it("reverts to a prior commit as a new revision, idempotently", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const v1 = await run(store.commitCard(input()));
      await run(
        store.commitCard(input({ content: "<main>v2</main>", baseVersion: v1.baseVersion, idempotencyKey: "k2" })),
      );
      const v1Sha = (await run(store.history(cid("welcome"), 10)))?.at(-1)?.sha ?? "";

      const revertInput = { cardId: cid("welcome"), targetSha: v1Sha, author: human, idempotencyKey: "r1" };
      const reverted = await run(store.revertCard(revertInput));
      expect(reverted).toMatchObject({ rev: 3, seq: 3, content: "<main>v1</main>" });
      expect(reverted?.baseVersion).not.toBe(v1.baseVersion);
      expect(await run(store.revertCard(revertInput))).toEqual(reverted);
      expect((await run(store.history(cid("welcome"), 10)))?.[0]?.message).toBe(`revert welcome to ${v1Sha}`);

      expect(await run(store.contentAt(cid("welcome"), v1Sha))).toBe("<main>v1</main>");
      expect(await run(store.contentAt(cid("welcome"), "deadbeef"))).toBeNull();
      expect(await run(store.contentAt(cid("ghost"), v1Sha))).toBeNull();

      const reused = await errorOf(store.revertCard({ ...revertInput, targetSha: "abcdef1" }));
      expect(reused._tag).toBe("ConflictError");
      expect(await run(store.revertCard({ ...revertInput, targetSha: "deadbeef", idempotencyKey: "r2" }))).toBeNull();
      expect(await run(store.revertCard({ ...revertInput, cardId: cid("ghost"), idempotencyKey: "r3" }))).toBeNull();
    }));
  it("lists board snapshots newest first, marks HEAD, and respects limits", () =>
    withTempBoard(async (dir) => {
      expect(await run((await open(dir)).boardHistory(40))).toEqual([]);
      const store = await open(dir);
      await run(store.commitCard(input()));
      await run(store.setHumanCanvas([], [], human));
      const head = (await run(store.snapshot())).head ?? "";
      const snapshots = await run(store.boardHistory(40));
      expect(snapshots.map((s) => [s.message, s.author, s.isHead, s.card])).toEqual([
        ["canvas", human, true, null],
        ["create welcome", agent, false, "welcome"],
      ]);
      expect(snapshots[0]).toMatchObject({ sha: head, shortSha: head.slice(0, 7) });
      expect(snapshots[1]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(await run(store.boardHistory(1))).toHaveLength(1);
    }));
  it("restores a whole snapshot in one forward commit that survives reload and can itself be undone", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const v1 = await run(store.commitCard(input()));
      await run(store.seedMark(markDraft(await run(store.nextMarkId()))));
      const target = (await run(store.boardHistory(1)))[0]?.sha ?? "";
      await run(
        store.commitCard(input({ kind: "md", content: "# v2", baseVersion: v1.baseVersion, idempotencyKey: "k2" })),
      );
      await run(store.commitCard(input({ id: cid("other"), idempotencyKey: "k3" })));
      await run(
        store.setHumanCanvas([{ id: "t1", kind: "text", seed: 1, x: 0, y: 0, text: "later", size: 20 }], [], human),
      );
      await run(store.nextMarkId());

      const restored = await run(store.restoreBoard(target.slice(0, 10), human));
      const head = (await run(store.snapshot())).head;
      expect(restored).toEqual({ sha: head, seq: 6, restoredFrom: target });
      const snap = await run(store.snapshot());
      expect(snap).toMatchObject({ seq: 6, canvasShapes: [], marks: [{ id: "m1" }] });
      expect(snap.cards.map((c) => [c.id, c.kind, c.content])).toEqual([["welcome", "html", "<main>v1</main>"]]);
      expect(await run(store.getCard(cid("welcome")))).toMatchObject({ kind: "html", content: "<main>v1</main>" });
      expect(await run(store.getMark(mid("m1")))).toMatchObject({ id: "m1" });
      expect((await messages(dir))[0]).toBe(`restore snapshot ${target.slice(0, 7)}`);
      expect(await run(store.nextMarkId())).toBe("m3");
      expect(await run((await open(dir)).snapshot())).toMatchObject({ seq: 6, cards: [{ id: "welcome" }] });

      const before = (await run(store.boardHistory(3)))[1]?.sha ?? "";
      expect(await run(store.restoreBoard(before, human))).toMatchObject({ seq: 7, restoredFrom: before });
      expect((await run(store.snapshot())).cards.map((c) => c.id).toSorted()).toEqual(["other", "welcome"]);
    }));
  it("counts each card that a restore changes as a new revision", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["same", "edited", "deleted"]);
      const head = async () => (await run(store.snapshot())).head!;
      const edit = async (id: CardId) => {
        const { baseVersion } = (await run(store.getCard(id)))!;
        await run(store.commitCard(input({ id, content: "v2", baseVersion, idempotencyKey: `edit ${id}` })));
        return head();
      };
      const restore = async (sha: string) => {
        await run(store.restoreBoard(sha, human));
        const { cards } = await run(store.snapshot());
        return cards.map((card) => [card.id, card.content.includes("v1") ? "v1" : "v2", card.seq, card.rev]);
      };
      const first = await head();
      await edit(cid("deleted"));
      const edited = await edit(cid("edited"));
      await run(store.deleteCard(cid("deleted"), human));
      expect(await restore(first)).toEqual([
        ["same", "v1", 1, 1],
        ["edited", "v1", 7, 3],
        ["deleted", "v1", 7, 3],
      ]);
      const restored = await head();
      const reopened = await open(dir);
      expect(await run(reopened.boardHistory(10))).toHaveLength(7);
      expect(await run(reopened.history(cid("same"), 10))).toMatchObject([{ rev: 1 }]);
      for (const id of [cid("edited"), cid("deleted")]) {
        const current = (await run(reopened.getCard(id)))!;
        expect(await run(reopened.history(id, 3))).toMatchObject([
          {
            sha: restored,
            rev: 3,
            label: "v3",
            author: human,
            baseVersion: current.baseVersion,
            message: `restore snapshot ${first.slice(0, 7)}`,
          },
          { rev: 2 },
          { rev: 1 },
        ]);
        expect(await run(reopened.contentAt(id, restored))).toBe(current.content);
      }
      const second = await restore(edited);
      expect(second.toSorted()).toEqual([
        ["deleted", "v2", 8, 4],
        ["edited", "v2", 8, 4],
        ["same", "v1", 1, 1],
      ]);
      const undone = await head();
      await run(store.deleteCard(cid("deleted"), human));
      expect(await restore(undone)).toContainEqual(["deleted", "v2", 10, 5]);
      const revert = { cardId: cid("edited"), targetSha: restored, author: agent, idempotencyKey: "undo" };
      expect(await run(store.revertCard(revert))).toMatchObject({ rev: 5, content: input().content });
      await run(store.deleteCard(cid("deleted"), human));
      expect(await run(store.commitCard(input({ id: cid("deleted"), idempotencyKey: "again" })))).toMatchObject({
        rev: 6,
      });
    }));
  it("restores nothing for unknown, unreachable, or pre-history SHAs and fails on a corrupt board.json", () =>
    withTempBoard((emptyDir) =>
      withTempBoard(async (dir) => {
        const empty = await open(emptyDir);
        expect(await run(empty.restoreBoard("abcdef1", human))).toBeNull();
        const store = await open(dir);
        await run(store.commitCard(input()));
        expect(await run(store.restoreBoard("deadbeef", human))).toBeNull();
        expect(await run(store.restoreBoard("--all", human))).toBeNull();
        expect(await run(store.restoreBoard("HEAD", human))).toBeNull();
        expect(await run(store.contentAt(cid("welcome"), "--format=%H"))).toBeNull();
        expect(await run(store.contentAt(cid("welcome"), "HEAD"))).toBeNull();
        expect(
          await run(
            store.revertCard({ cardId: cid("welcome"), targetSha: "--help", author: agent, idempotencyKey: "opt" }),
          ),
        ).toBeNull();
        const head = (await run(store.snapshot())).head!;
        expect(await run(empty.restoreBoard(head, human))).toBeNull();
        await sql`update draugh_history set state='{}' where board=${boardKey(dir)}`;
        expect(await errorOf(store.restoreBoard(head, human))).toMatchObject({ _tag: "InternalError" });
      }),
    ));
  it("keeps the same body on rename and the previous kind in earlier snapshots", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const v1 = await run(store.commitCard(input()));
      const first = (await run(store.snapshot())).head!;
      const v2 = await run(
        store.commitCard(input({ title: "Renamed", baseVersion: v1.baseVersion, idempotencyKey: "k2" })),
      );
      const renamed = (await run(store.snapshot())).head!;
      expect(v2.content).toBe(v1.content);
      expect(await sql`select version from draugh_bodies where board=${boardKey(dir)}`).toHaveLength(1);
      await run(
        store.commitCard(input({ kind: "md", content: "# hi", baseVersion: v2.baseVersion, idempotencyKey: "k3" })),
      );
      expect(await run(store.getCard(v1.id))).toMatchObject({ kind: "md", content: "# hi" });
      expect(await run(store.contentAt(v1.id, first))).toBeNull();
      expect(await run(store.history(v1.id, 10))).toMatchObject([{ rev: 3 }]);
      await run(store.restoreBoard(first, human));
      expect(await run(store.getCard(v1.id))).toEqual({ ...v1, seq: 4, rev: 4 });
      await run(store.restoreBoard(renamed, human));
      const reopened = await open(dir);
      expect((await run(reopened.history(v1.id, 1)))?.[0]?.baseVersion).toBe(v2.baseVersion);
      expect(await run(reopened.getCard(v1.id))).toMatchObject({
        title: "Renamed",
        content: v1.content,
        baseVersion: v2.baseVersion,
      });
    }));

  it("rejects ambiguous SHA prefixes without changing the Board", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b"]);
      const [second, first] = await run(store.boardHistory(2));
      const prefix = "abcdef1";
      const sha = prefix.padEnd(40, "0");
      await sql`update draugh_history set sha=${sha} where board=${boardKey(dir)} and sha=${first!.sha}`;
      await sql`update draugh_history set sha=${prefix.padEnd(40, "1")} where board=${boardKey(dir)} and sha=${second!.sha}`;
      const before = await run(store.snapshot());
      expect(await run(store.restoreBoard(prefix, human))).toBeNull();
      expect(await run(store.contentAt(cid("a"), prefix))).toBeNull();
      expect(await run(store.snapshot())).toEqual(before);
      expect(await run(store.contentAt(cid("a"), sha))).toBe("<main>v1</main>");
    }));

  it("replays pending autofits in card order, including a repeated resize and a deletion", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b", "c", "d"]);
      await run(store.syncAutoFitHeight(cid("a"), 500));
      await run(store.syncAutoFitHeight(cid("b"), 520));
      await run(store.syncAutoFitHeight(cid("a"), 540));
      await run(store.placeCard(cid("b"), { x: 123 }, human));
      const placed = await run(store.snapshot());
      expect(placed.cards.map((c) => c.id)).toEqual(["c", "d", "a", "b"]);
      await run(store.syncAutoFitHeight(cid("d"), 580));
      await run(store.syncAutoFitHeight(cid("c"), 600));
      await run(store.deleteCard(cid("c"), human));
      const deleted = await run(store.snapshot());
      expect(deleted.cards.map((c) => c.id)).toEqual(["a", "b", "d"]);
      for (const snap of [placed, deleted]) {
        await run(store.restoreBoard(snap.head!, human));
        expect((await run(store.snapshot())).cards.map(({ id, frame }) => [id, frame])).toEqual(
          snap.cards.map(({ id, frame }) => [id, frame]),
        );
      }
    }));

  it("replays edge removals and mark patches without changing surviving edges or unrelated marks", () =>
    withTempBoard(async (dir) => {
      const store = await openWithCards(dir, ["a", "b", "c", "d", "e"]);
      const ab = { from: cid("a"), to: cid("b") };
      const ac = { from: cid("a"), to: cid("c") };
      const cd = { from: cid("c"), to: cid("d") };
      const be = { from: cid("b"), to: cid("e") };
      for (const edge of [ab, ac, cd, be]) await run(store.setEdge(edge, true, agent));
      await run(store.setEdge({ ...ab, style: "sketchy" }, true, agent));
      const mark = markDraft("m1");
      await run(store.seedMark({ ...mark, target: { ...mark.target, cardId: cid("c") } }));
      await run(store.seedMark(markDraft("m2")));
      await run(store.updateMark(mid("m2"), (m) => ({ ...m, text: "updated" })));
      await run(store.submitMarks([mid("m2")], "2026-01-01T01:00:00.000Z", human, {}));
      await run(store.setEdge(ab, false, agent));
      const disconnected = await run(store.snapshot());
      await run(store.deleteCard(cid("c"), human));
      const deleted = await run(store.snapshot());
      expect(deleted.edges).toEqual([be]);
      expect(deleted.marks[0]?.target.cardId).toBeNull();
      for (const snap of [disconnected, deleted]) {
        await run(store.restoreBoard(snap.head!, human));
        const restored = await run(store.snapshot());
        expect(restored.edges).toEqual(snap.edges);
        expect(restored.marks).toEqual(snap.marks);
        expect(restored.cards.map((card) => card.id)).toEqual(snap.cards.map((card) => card.id));
      }
    }));

  it("preserves canvas order across a batch boundary and only records the edited shape", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const shapes = Array.from({ length: 1001 }, (_, i) => ({
        id: "s" + i,
        kind: "text" as const,
        seed: i + 1,
        x: i,
        y: 0,
        text: "original",
        size: 16,
      }));
      await run(store.setHumanCanvas(shapes, [], human));
      const edited = { ...shapes[500]!, text: "changed" };
      const next = shapes.with(500, edited);
      await run(store.setHumanCanvas(next, [], human));
      const snap = await run(store.snapshot());
      expect(snap.canvasShapes).toEqual(next);
      const [row] = await sql<
        { delta: string }[]
      >`select delta from draugh_history where board=${boardKey(dir)} and sha=${snap.head}`;
      expect(decodeHistoryDelta(row!.delta).canvasShapes).toEqual({ upsert: [edited] });
      await run(store.setHumanCanvas([], [], human));
      await run(store.restoreBoard(snap.head!, human));
      expect((await run((await open(dir)).snapshot())).canvasShapes).toEqual(next);
    }));

  it("writes deltas between periodic keyframes and restores accurately before and after a keyframe", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const a = await run(store.commitCard(input({ id: cid("a"), idempotencyKey: "a1" })));
      await run(store.commitCard(input({ id: cid("b"), idempotencyKey: "b1" })));
      await run(store.setEdge({ from: cid("a"), to: cid("b") }, true, agent));
      await run(store.setEdge({ from: cid("a"), to: cid("b"), style: "sketchy" }, true, agent));
      const { mark: m1 } = await run(
        store.createMark({
          author: human,
          status: "open",
          text: "edge note",
          target: { cardId: null, x: 0, y: 0, w: 10, h: 10, ref: { kind: "edge", id: "a->b" } },
          anchor: { x: 12, y: 34 },
          strokes: [],
          shapes: [],
          replies: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          resolvedAt: null,
        }),
      );
      await run(store.submitMarks([m1.id], "2026-01-01T01:00:00.000Z", human, {}));
      const s1 = { id: "s1", kind: "text" as const, seed: 1, x: 0, y: 0, text: "one", size: 16 };
      const s2 = { id: "s2", kind: "text" as const, seed: 2, x: 10, y: 0, text: "two", size: 16 };
      const f1 = { id: "f1", name: "Frame 1", x: 0, y: 0, w: 100, h: 100 };
      await run(store.setHumanCanvas([s1, s2], [f1], human));
      await run(store.setHumanCanvas([s2, s1], [f1], human));
      await run(
        store.updateCanvas(
          () =>
            Effect.succeed({
              agentPrimitives: [{ id: "p1", kind: "rect", x: 0, y: 0, w: 20, h: 10, color: "#2f3cff", author: agent }],
            }),
          "draw p1",
          agent,
        ),
      );

      await run(store.syncAutoFitHeight(cid("a"), 520));
      await run(store.setPalette("light", human));
      const midSha = (await run(store.snapshot())).head!;
      const midSnap = await run(store.snapshot());

      await run(store.syncAutoFitHeight(cid("b"), 480));
      await run(store.deleteCard(cid("b"), human));

      let bv = a.baseVersion;
      for (let i = 0; i < 60; i++) {
        const next = await run(
          store.commitCard(
            input({ id: cid("a"), content: `<main>v${i + 2}</main>`, baseVersion: bv, idempotencyKey: `loop-${i}` }),
          ),
        );
        bv = next.baseVersion;
      }

      const historyRows = await sql<{ is_keyframe: boolean; state: string | null; delta: string | null }[]>`
        select is_keyframe, state, delta from draugh_history where board=${boardKey(dir)} order by ordinal asc`;
      expect(historyRows.length).toBeGreaterThan(65);
      expect(historyRows[0]).toMatchObject({ is_keyframe: true });
      expect(historyRows[1]).toMatchObject({ is_keyframe: false, state: null });
      expect(historyRows[64]).toMatchObject({ is_keyframe: true, delta: null });
      expect(historyRows[65]).toMatchObject({ is_keyframe: false, state: null });

      const afterKeyframeSha = (await run(store.snapshot())).head!;
      expect(await run(store.contentAt(cid("a"), midSha))).toBe("<main>v1</main>");
      expect(await run(store.contentAt(cid("a"), afterKeyframeSha))).toBe("<main>v61</main>");

      await run(store.restoreBoard(midSha, human));
      const restored = await run(store.snapshot());
      expect(restored.palette).toBe("light");
      expect(restored.edges).toEqual(midSnap.edges);
      expect(restored.canvasShapes.map((s) => s.id)).toEqual(["s2", "s1"]);
      expect(restored.canvasFrames).toEqual([f1]);
      expect(restored.agentPrimitives.map((p) => p.id)).toEqual(["p1"]);
      expect(restored.cards.find((c) => c.id === "a")?.frame.h).toBe(520);
      expect(restored.marks[0]?.submittedAt).toBe("2026-01-01T01:00:00.000Z");

      await run(store.restoreBoard(afterKeyframeSha, human));
      expect((await run(store.getCard(cid("a"))))?.content).toBe("<main>v61</main>");
      expect(await run(store.getCard(cid("b")))).toBeNull();
    }));

  it("rejects corrupt or missing history keyframes and deltas with InternalError", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.commitCard(input()));
      const keyframeSha = (await run(store.snapshot())).head!;
      await run(store.setPalette("light", human));
      const deltaSha = (await run(store.snapshot())).head!;

      await sql`update draugh_history set delta='{}' where board=${boardKey(dir)} and sha=${deltaSha}`;
      expect(await errorOf(store.restoreBoard(deltaSha, human))).toMatchObject({ _tag: "InternalError" });
      expect(await errorOf(store.contentAt(cid("welcome"), deltaSha))).toMatchObject({ _tag: "InternalError" });

      await sql`update draugh_history set delta=null where board=${boardKey(dir)} and sha=${deltaSha}`;
      expect(await errorOf(store.restoreBoard(deltaSha, human))).toMatchObject({ _tag: "InternalError" });

      await sql`update draugh_history set state=null where board=${boardKey(dir)} and sha=${keyframeSha}`;
      expect(await errorOf(store.restoreBoard(keyframeSha, human))).toMatchObject({ _tag: "InternalError" });
      expect(await errorOf(store.restoreBoard(deltaSha, human))).toMatchObject({ _tag: "InternalError" });
    }));
});
