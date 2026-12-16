import { boardKey } from "./database.ts";
import { describe, expect, it } from "vitest";
import { cid, mid } from "../../../test/fakes.ts";
import {
  agent,
  human,
  withTempBoard,
  run,
  open,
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
      await run(
        store.placeCard(
          cid("other"),
          {
            edges: [
              { from: cid("notes"), to: cid("other") },
              { from: cid("welcome"), to: cid("other") },
            ],
          },
          human,
        ),
      );
      await run(store.placeCard(cid("notes"), { edges: [{ from: cid("welcome"), to: cid("notes") }] }, human));
      expect(await run(store.history(cid("notes"), 5))).toHaveLength(1);

      expect(await run(store.deleteCard(cid("notes"), human))).toEqual({ deleted: true, seq: 6 });
      expect((await run(store.boardHistory(1)))[0]).toMatchObject({ message: "delete notes", author: human });
      const snap = await run(store.snapshot());
      expect(snap.seq).toBe(6);
      expect(snap.cards.map((c) => c.id).toSorted()).toEqual(["other", "welcome"]);
      expect(snap.edges).toEqual([{ from: "welcome", to: "other" }]);
      expect(await run(store.getCard(cid("notes")))).toBeNull();
      expect(await run(store.history(cid("notes"), 5))).toBeNull();

      expect(await run(store.deleteCard(cid("notes"), human))).toEqual({ deleted: false, seq: 6 });
      const reopened = await open(dir);
      expect((await run(reopened.snapshot())).cards.map((c) => c.id).toSorted()).toEqual(["other", "welcome"]);
      expect(await run(reopened.commitCard(input({ id: cid("notes"), idempotencyKey: "k9" })))).toMatchObject({
        rev: 1,
      });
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
      expect(reverted).toMatchObject({ rev: 3, seq: 3, content: "<main>v1</main>", baseVersion: v1.baseVersion });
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
      expect(snapshots.map((s) => [s.message, s.author, s.isHead])).toEqual([
        ["canvas", human, true],
        ["create welcome", agent, false],
      ]);
      expect(snapshots[0]).toMatchObject({ sha: head, shortSha: head.slice(0, 7) });
      expect(snapshots[1]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(await run(store.boardHistory(1))).toHaveLength(1);
    }));
  it("restores a whole snapshot in one forward commit that survives reload and can itself be undone", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const v1 = await run(store.commitCard(input()));
      await run(store.saveMark(markDraft(await run(store.nextMarkId()))));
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
      expect(v2.content).toBe(v1.content);
      expect(await sql`select version from draugh_bodies where board=${boardKey(dir)}`).toHaveLength(1);
      await run(
        store.commitCard(input({ kind: "md", content: "# hi", baseVersion: v2.baseVersion, idempotencyKey: "k3" })),
      );
      expect(await run(store.getCard(v1.id))).toMatchObject({ kind: "md", content: "# hi" });
      expect(await run(store.contentAt(v1.id, first))).toBeNull();
      expect(await run(store.history(v1.id, 10))).toMatchObject([{ rev: 3 }]);
      await run(store.restoreBoard(first, human));
      expect(await run(store.getCard(v1.id))).toEqual(v1);
    }));
});
