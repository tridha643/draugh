import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cid } from "../../../test/fakes.ts";
import { agent, human, withTempBoard, run, open, gitLog, input, errorOf, gitConfig } from "../../../test/git-store.ts";
import { baseVersionOf } from "../../domain/board.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "../../domain/limits.ts";
import { isValidGitSha, makeGitBoardStore, putIdempotencyEntry } from "./store.ts";

describe("adapters/git/store", () => {
  it("keeps side files and other boards out of history, adding missing entries to an older .gitignore without re-initializing its repo", () =>
    withTempBoard((fresh) =>
      withTempBoard((old) =>
        withTempBoard(async (terminated) => {
          const IGNORED =
            "idempotency.json\nauth.json\ncursors.json\nevents.ndjson\nworkspace.json\ntrace.json\nboards/\n*.tmp\n";
          await expect(open(fresh)).resolves.toBeDefined();
          expect(readFileSync(join(fresh, ".gitignore"), "utf8")).toBe(IGNORED);
          expect(gitConfig(fresh, "user.email")).toBe("desk@localhost");
          await open(fresh);
          expect(readFileSync(join(fresh, ".gitignore"), "utf8")).toBe(IGNORED);
          execFileSync("git", ["-C", old, "init", "-q"]);
          execFileSync("git", ["-C", old, "config", "user.name", "someone"]);
          writeFileSync(join(old, ".gitignore"), "auth.json\ncustom");
          rmSync(join(old, ".git", "description"));
          await open(old);
          expect(gitConfig(old, "user.name")).toBe("someone");
          expect(existsSync(join(old, ".git", "description"))).toBe(false);
          expect(readFileSync(join(old, ".gitignore"), "utf8")).toBe(
            "auth.json\ncustom\nidempotency.json\ncursors.json\nevents.ndjson\nworkspace.json\ntrace.json\nboards/\n*.tmp\n",
          );
          execFileSync("git", ["-C", terminated, "init", "-q"]);
          writeFileSync(join(terminated, ".gitignore"), "custom\n");
          await open(terminated);
          expect(readFileSync(join(terminated, ".gitignore"), "utf8")).toBe(`custom\n${IGNORED}`);
        }),
      ),
    ));
  it("keeps the agent trace in an uncommitted trace.json that survives reload and never moves seq", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(store.commitCard(input()));
      expect(await run(store.readTrace())).toEqual([]);
      const first = { kind: "prompt", title: "plan it" } as const;
      const second = { kind: "tool", title: "Bash ls", status: "ok" } as const;
      expect(await run(store.updateTrace((current) => [...current, first]))).toEqual([first]);
      expect(await run(store.updateTrace((current) => [...current, second]))).toEqual([first, second]);
      expect(await run(store.readTrace())).toEqual([first, second]);
      expect(readFileSync(join(dir, "trace.json"), "utf8")).toBe(`${JSON.stringify([first, second])}\n`);
      expect((await run(store.snapshot())).seq).toBe(1);
      expect(execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" })).toBe("");
      expect(await run((await open(dir)).readTrace())).toEqual([first, second]);
      writeFileSync(join(dir, "trace.json"), JSON.stringify([first, { kind: "gone", title: "x" }]));
      expect(await run((await open(dir)).readTrace())).toEqual([first]);
    }));
  it("fails with an InternalError when .gitignore cannot be written", () =>
    withTempBoard(async (dir) => {
      mkdirSync(join(dir, ".gitignore"));
      expect(await errorOf(makeGitBoardStore(dir))).toMatchObject({
        _tag: "InternalError",
        message: "cannot write .git/config or .gitignore",
      });
    }));
  it("fails with an InternalError when trace.json cannot be read or written, keeping the prior trace", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const step = { kind: "prompt", title: "plan it" } as const;
      await run(store.updateTrace(() => [step]));
      rmSync(join(dir, "trace.json"));
      mkdirSync(join(dir, "trace.json", "blocked"), { recursive: true });
      expect(await errorOf(store.updateTrace(() => []))).toMatchObject({
        _tag: "InternalError",
        message: "cannot write trace.json",
      });
      expect(await run(store.readTrace())).toEqual([step]);
      expect(await errorOf(makeGitBoardStore(dir))).toMatchObject({
        _tag: "InternalError",
        message: "cannot load trace.json",
      });
    }));
  it("creates a card as a 1:1 file, commits it, and reloads state from disk", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const card = await run(store.commitCard(input()));
      expect(card).toMatchObject({ rev: 1, seq: 1, baseVersion: baseVersionOf("<main>v1</main>"), author: agent });
      expect(card.frame).toEqual({ x: 0, y: 0, w: 640, h: 400, zIndex: 0, heightMode: "auto" });
      expect(readFileSync(join(dir, "cards/welcome.html"), "utf8")).toBe("<main>v1</main>");
      expect(gitLog(dir, "cards/welcome.html")).toEqual(["create welcome"]);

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
  it("persists a kind's render hints, keeps them on updates that omit them, and stores code under .code.txt", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const meta = { language: "ts", lineStart: 7, cols: 80 } as const;
      const v1 = await run(store.commitCard(input({ kind: "code", content: "const a = 1;", meta })));
      expect(v1.meta).toEqual({ language: "ts", lineStart: 7 });
      expect(readFileSync(join(dir, "cards/welcome.code.txt"), "utf8")).toBe("const a = 1;");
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
      expect(stale).toMatchObject({ _tag: "ConflictError", currentBaseVersion: v2.baseVersion });

      const createAgain = await errorOf(store.commitCard(input({ idempotencyKey: "k4" })));
      expect(createAgain).toMatchObject({ _tag: "ConflictError", currentBaseVersion: v2.baseVersion });

      const missing = await errorOf(
        store.commitCard(input({ id: cid("ghost"), baseVersion: v1.baseVersion, idempotencyKey: "k5" })),
      );
      expect(missing).toMatchObject({ _tag: "ConflictError", currentBaseVersion: null });
    }));
  it("replays a repeated idempotency key and rejects the same key with a different payload", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      const first = await run(store.commitCard(input()));
      expect(await run(store.commitCard(input()))).toEqual(first);
      expect((await run(store.snapshot())).seq).toBe(1);

      const mismatch = await errorOf(store.commitCard(input({ content: "<main>other</main>" })));
      expect(mismatch).toMatchObject({ _tag: "ConflictError", currentBaseVersion: first.baseVersion });

      const otherAuthor = await errorOf(store.commitCard(input({ author: human })));
      expect(otherAuthor).toMatchObject({ _tag: "ConflictError", message: "card already exists" });

      const reopened = await open(dir);
      expect(await run(reopened.commitCard(input()))).toEqual(first);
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
      expect(placed).toMatchObject({ rev: 1, seq: 3, author: human, content: "<main>v1</main>" });
      expect(placed?.frame).toEqual({ x: 40, y: 0, w: 640, h: 400, zIndex: 3, heightMode: "auto" });
      expect((await run(store.snapshot())).edges).toEqual([{ from: "notes", to: "welcome" }]);

      const styled = { from: cid("notes"), to: cid("welcome"), style: "sketchy", bend: { dx: 5, dy: 6 } } as const;
      await run(store.placeCard(cid("welcome"), { edges: [styled] }, human));
      expect((await run(store.snapshot())).edges).toEqual([styled]);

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
  it("syncs autofit heights into board.json without a git commit, and the next commit folds them in", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(
        store.commitCard(input({ kind: "md", frame: { x: 0, y: 0, w: 560, h: 202, zIndex: 0, heightMode: "auto" } })),
      );
      await run(store.commitCard(input({ id: cid("pinned"), idempotencyKey: "k2" })));
      await run(store.placeCard(cid("pinned"), { h: 300 }, human));
      const commits = gitLog(dir, "board.json").length;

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
      expect((await run(store.syncAutoFitHeight(cid("welcome"), 876)))?.card.frame.h).toBe(876);
      expect((await run(store.snapshot())).cards.find((c) => c.id === "welcome")?.frame.h).toBe(876);
      expect(gitLog(dir, "board.json")).toHaveLength(commits);
      expect(JSON.parse(readFileSync(join(dir, "board.json"), "utf8"))).toMatchObject({ seq: 5 });

      const reopened = await open(dir);
      expect((await run(reopened.getCard(cid("welcome"))))?.frame.h).toBe(876);
      await run(reopened.placeCard(cid("pinned"), { x: 5 }, human));
      const committed = execFileSync("git", ["-C", dir, "show", "HEAD:board.json"], { encoding: "utf8" });
      expect(JSON.parse(committed).cards.find((c: { id: string }) => c.id === "welcome").frame.h).toBe(876);
    }));
  it("fails an autofit sync with an InternalError when board.json cannot be written", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      await run(
        store.commitCard(input({ kind: "md", frame: { x: 0, y: 0, w: 560, h: 200, zIndex: 0, heightMode: "auto" } })),
      );
      rmSync(join(dir, "board.json"));
      mkdirSync(join(dir, "board.json", "blocked"), { recursive: true });
      expect(await errorOf(store.syncAutoFitHeight(cid("welcome"), 400))).toMatchObject({
        _tag: "InternalError",
        message: "cannot write board.json",
      });
      expect((await run(store.getCard(cid("welcome"))))?.frame.h).toBe(200);
    }));

  it("validates git SHA revspecs and caps idempotency entries", () => {
    expect(isValidGitSha("abcdef1")).toBe(true);
    expect(isValidGitSha("0123456789abcdef0123456789abcdef01234567")).toBe(true);
    for (const bad of [
      "abcdef",
      "0123456789abcdef0123456789abcdef012345678",
      "--format=%H",
      "-n1",
      "HEAD",
      "ABCDEF1",
      "abcdef1:board.json",
    ]) {
      expect(isValidGitSha(bad), bad).toBe(false);
    }

    const sampleCard = {
      id: cid("welcome"),
      kind: "md" as const,
      title: "W",
      frame: { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
      baseVersion: baseVersionOf("x"),
      rev: 1,
      seq: 1,
      author: agent,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const seeded = Object.fromEntries(
      Array.from({ length: MAX_IDEMPOTENCY_ENTRIES }, (_, i) => [
        `slot_${i}`,
        { fingerprint: `fp_${i}`, sha: "abcdef1", card: sampleCard },
      ]),
    );
    const overflowed = putIdempotencyEntry(seeded, `slot_${MAX_IDEMPOTENCY_ENTRIES}`, {
      fingerprint: "overflow",
      sha: "abcdef1",
      card: sampleCard,
    });
    expect(Object.keys(overflowed)).toHaveLength(MAX_IDEMPOTENCY_ENTRIES);
    expect("slot_0" in overflowed).toBe(false);
    expect(`slot_${MAX_IDEMPOTENCY_ENTRIES}` in overflowed).toBe(true);
    const updated = putIdempotencyEntry(overflowed, "slot_5", {
      fingerprint: "updated",
      sha: "abcdef1",
      card: sampleCard,
    });
    expect(Object.keys(updated)).toHaveLength(MAX_IDEMPOTENCY_ENTRIES);
    expect("slot_1" in updated).toBe(true);
    expect(Object.keys(updated).at(-1)).toBe("slot_5");
  });

  it("persists the mark counter across reloads and tolerates an already-missing card file on delete", () =>
    withTempBoard(async (dir) => {
      const store = await open(dir);
      expect(await run(store.nextMarkId())).toBe("m1");
      expect(await run((await open(dir)).nextMarkId())).toBe("m2");
      await run(store.commitCard(input()));
      rmSync(join(dir, "cards", "welcome.html"));
      expect(await run(store.deleteCard(cid("welcome"), human))).toMatchObject({ deleted: true });
    }));

  it("blocks symlink escapes when loading board card files", () =>
    withTempBoard((outside) =>
      withTempBoard(async (dir) => {
        const store = await open(dir);
        await run(store.commitCard(input()));

        rmSync(join(dir, "cards", "welcome.html"));
        symlinkSync(join(dir, "board.json"), join(dir, "cards", "welcome.html"));
        expect(await errorOf(makeGitBoardStore(dir))).toMatchObject({
          _tag: "InternalError",
          message: "cannot load board state",
        });

        rmSync(join(dir, "cards"), { recursive: true, force: true });
        writeFileSync(join(outside, "welcome.html"), "escaped");
        symlinkSync(outside, join(dir, "cards"));
        expect(await errorOf(makeGitBoardStore(dir))).toMatchObject({
          _tag: "InternalError",
          message: "cannot load board state",
        });
      }),
    ));

  it("blocks symlink escapes when writing board card files", () =>
    withTempBoard((outside) =>
      withTempBoard(async (dir) => {
        const store = await open(dir);
        symlinkSync(join(dir, ".gitignore"), join(dir, "cards", "sym.html"));
        expect(
          await errorOf(
            store.commitCard(input({ id: cid("sym"), idempotencyKey: "sym-write", content: "<main>x</main>" })),
          ),
        ).toMatchObject({ _tag: "InternalError", message: "cannot write board files" });

        rmSync(join(dir, "cards"), { recursive: true, force: true });
        symlinkSync(outside, join(dir, "cards"));
        expect(
          await errorOf(
            store.commitCard(input({ id: cid("second"), idempotencyKey: "escape-write", content: "<main>x</main>" })),
          ),
        ).toMatchObject({ _tag: "InternalError", message: "cannot write board files" });
        expect(existsSync(join(outside, "second.html"))).toBe(false);
      }),
    ));
});
