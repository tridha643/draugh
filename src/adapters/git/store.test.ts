import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { makeMark } from "../../../test/fakes.ts";
import { CardId, InstanceId, MarkId, baseVersionOf, type MarkRecord } from "../../domain/board.ts";
import type { CommitCardInput, GitBoardStoreShape } from "../../ports/git-store.ts";
import { makeGitBoardStore } from "./store.ts";

const cid = Schema.decodeSync(CardId);
const iid = Schema.decodeSync(InstanceId);
const mid = Schema.decodeSync(MarkId);
const agent = iid("codex@vps-1");
const human = iid("tri@mac");

const dirs: string[] = [];
const tempBoard = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-git-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
const open = (dir = tempBoard()): Promise<GitBoardStoreShape> => run(makeGitBoardStore(dir));
const gitLog = (dir: string, path: string): ReadonlyArray<string> =>
  execFileSync("git", ["-C", dir, "log", "--format=%s", "--", path], { encoding: "utf8" }).trim().split("\n");

const input = (overrides: Partial<CommitCardInput> = {}): CommitCardInput => ({
  id: cid("welcome"),
  kind: "html",
  title: "Welcome",
  content: "<main>v1</main>",
  baseVersion: null,
  frame: undefined,
  edges: undefined,
  message: "create welcome",
  author: agent,
  idempotencyKey: "k1",
  ...overrides,
});

const markDraft = (id: string): Omit<MarkRecord, "seq"> => ({
  id: mid(id),
  author: human,
  status: "open",
  text: "tighten",
  target: { cardId: cid("welcome"), x: 0, y: 0, w: 10, h: 10 },
  anchor: { x: 1, y: 1 },
  strokes: [],
  shapes: [],
  replies: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
});

const errorOf = <A, E>(effect: Effect.Effect<A, E>): Promise<E> => run(Effect.flip(effect));

const gitConfig = (dir: string, key: string): string =>
  execFileSync("git", ["-C", dir, "config", key], { encoding: "utf8" }).trim();

describe("adapters/git/store", () => {
  it("keeps side files and other boards out of history, adding missing entries to an older .gitignore", async () => {
    const IGNORED =
      "idempotency.json\nauth.json\ncursors.json\nevents.ndjson\nworkspace.json\ntrace.json\nboards/\n*.tmp\n";
    const fresh = tempBoard();
    await open(fresh);
    expect(readFileSync(join(fresh, ".gitignore"), "utf8")).toBe(IGNORED);
    expect(gitConfig(fresh, "user.email")).toBe("desk@localhost");
    await open(fresh);
    expect(readFileSync(join(fresh, ".gitignore"), "utf8")).toBe(IGNORED);
    const old = tempBoard();
    execFileSync("git", ["-C", old, "init", "-q"]);
    execFileSync("git", ["-C", old, "config", "user.name", "someone"]);
    writeFileSync(join(old, ".gitignore"), "auth.json\ncustom");
    await open(old);
    expect(gitConfig(old, "user.name")).toBe("someone");
    expect(readFileSync(join(old, ".gitignore"), "utf8")).toBe(
      "auth.json\ncustom\nidempotency.json\ncursors.json\nevents.ndjson\nworkspace.json\ntrace.json\nboards/\n*.tmp\n",
    );
    const terminated = tempBoard();
    execFileSync("git", ["-C", terminated, "init", "-q"]);
    writeFileSync(join(terminated, ".gitignore"), "custom\n");
    await open(terminated);
    expect(readFileSync(join(terminated, ".gitignore"), "utf8")).toBe(`custom\n${IGNORED}`);
  });

  it("keeps the agent trace in an uncommitted trace.json that survives reload and never moves seq", async () => {
    const dir = tempBoard();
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
  });

  it("fails with an InternalError when trace.json cannot be read or written, keeping the prior trace", async () => {
    const dir = tempBoard();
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
  });

  it("creates a card as a 1:1 file, commits it, and reloads state from disk", async () => {
    const dir = tempBoard();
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
  });

  it("persists a kind's render hints, keeps them on updates that omit them, and stores code under .code.txt", async () => {
    const dir = tempBoard();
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
  });

  it("updates on a matching baseVersion and rejects stale or create-only writes with the current version", async () => {
    const store = await open();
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
  });

  it("replays a repeated idempotency key and rejects the same key with a different payload", async () => {
    const dir = tempBoard();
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
  });

  it("places a card: merges the frame, replaces inbound edges, bumps seq, and keeps rev", async () => {
    const store = await open();
    await run(store.commitCard(input()));
    await run(store.commitCard(input({ id: cid("notes"), idempotencyKey: "k2" })));
    const placed = await run(
      store.placeCard(cid("welcome"), { x: 40, zIndex: 3, edges: [{ from: cid("notes"), to: cid("welcome") }] }, human),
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
  });

  it("restyles an already-listed edge sent with another card's write instead of duplicating it", async () => {
    const store = await open();
    const edge = { from: cid("welcome"), to: cid("notes") };
    await run(store.commitCard(input()));
    await run(store.commitCard(input({ id: cid("notes"), idempotencyKey: "k2", edges: [edge] })));
    await run(store.commitCard(input({ id: cid("third"), idempotencyKey: "k3", edges: [edge, edge] })));
    await run(store.placeCard(cid("welcome"), { edges: [{ ...edge, style: "sketchy" }] }, human));
    expect((await run(store.snapshot())).edges).toEqual([{ ...edge, style: "sketchy" }]);
  });

  it("locks the height when a place patches h without a heightMode", async () => {
    const store = await open();
    await run(store.commitCard(input()));
    expect((await run(store.placeCard(cid("welcome"), { h: 500 }, human)))?.frame).toMatchObject({
      h: 500,
      heightMode: "fixed",
    });
    expect((await run(store.placeCard(cid("welcome"), { h: 520, heightMode: "auto" }, human)))?.frame).toMatchObject({
      h: 520,
      heightMode: "auto",
    });
  });

  it("syncs autofit heights into board.json without a git commit, and the next commit folds them in", async () => {
    const dir = tempBoard();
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
  });

  it("fails an autofit sync with an InternalError when board.json cannot be written", async () => {
    const dir = tempBoard();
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
  });

  it("deletes a card: removes its file, card, and every touching edge in one commit, then survives reload", async () => {
    const dir = tempBoard();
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
    expect(existsSync(join(dir, "cards/notes.md"))).toBe(false);
    expect(execFileSync("git", ["-C", dir, "log", "-1", "--format=%s%n%an"], { encoding: "utf8" })).toBe(
      "delete notes\ntri@mac\n",
    );
    expect(execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" })).toBe("");
    const snap = await run(store.snapshot());
    expect(snap.seq).toBe(6);
    expect(snap.cards.map((c) => c.id).toSorted()).toEqual(["other", "welcome"]);
    expect(snap.edges).toEqual([{ from: "welcome", to: "other" }]);
    expect(await run(store.getCard(cid("notes")))).toBeNull();
    expect(await run(store.history(cid("notes"), 5))).toBeNull();

    expect(await run(store.deleteCard(cid("notes"), human))).toEqual({ deleted: false, seq: 6 });
    const reopened = await open(dir);
    expect((await run(reopened.snapshot())).cards.map((c) => c.id).toSorted()).toEqual(["other", "welcome"]);
    expect(await run(reopened.commitCard(input({ id: cid("notes"), idempotencyKey: "k9" })))).toMatchObject({ rev: 1 });
  });

  it("lists history newest first with v-labels, SHAs, authors, and baseVersions", async () => {
    const store = await open();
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
  });

  it("reverts to a prior commit as a new revision, idempotently", async () => {
    const store = await open();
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
  });

  it("lists board snapshots newest first, marks HEAD, and skips commits without an instance author", async () => {
    const dir = tempBoard();
    expect(await run((await open(dir)).boardHistory(40))).toEqual([]);
    execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "manual"]);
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
  });

  it("restores a whole snapshot in one forward commit that survives reload and can itself be undone", async () => {
    const dir = tempBoard();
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
    expect(readFileSync(join(dir, "cards/welcome.html"), "utf8")).toBe("<main>v1</main>");
    expect(existsSync(join(dir, "cards/welcome.md"))).toBe(false);
    expect(existsSync(join(dir, "cards/other.html"))).toBe(false);
    expect(execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" })).toBe("");
    expect(gitLog(dir, "board.json")[0]).toBe(`restore snapshot ${target.slice(0, 7)}`);
    expect(await run(store.nextMarkId())).toBe("m3");
    expect(await run((await open(dir)).snapshot())).toMatchObject({ seq: 6, cards: [{ id: "welcome" }] });

    const before = (await run(store.boardHistory(3)))[1]?.sha ?? "";
    expect(await run(store.restoreBoard(before, human))).toMatchObject({ seq: 7, restoredFrom: before });
    expect((await run(store.snapshot())).cards.map((c) => c.id).toSorted()).toEqual(["other", "welcome"]);
  });

  it("restores nothing for unknown, unreachable, or pre-history SHAs and fails on a corrupt board.json", async () => {
    const empty = await open();
    expect(await run(empty.restoreBoard("abcdef1", human))).toBeNull();
    const dir = tempBoard();
    const store = await open(dir);
    await run(store.commitCard(input()));
    expect(await run(store.restoreBoard("deadbeef", human))).toBeNull();
    const dangling = execFileSync("git", ["-C", dir, "commit-tree", "HEAD^{tree}", "-m", "dangling"], {
      encoding: "utf8",
    }).trim();
    expect(await run(store.restoreBoard(dangling, human))).toBeNull();
    writeFileSync(join(dir, "board.json"), "{}");
    execFileSync("git", ["-C", dir, "commit", "-q", "-am", "corrupt"]);
    const corrupt = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(await errorOf(store.restoreBoard(corrupt, human))).toMatchObject({
      _tag: "InternalError",
      message: "cannot decode board.json",
    });
  });

  it("leaves an unchanged card body alone on disk when only the title changes", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const v1 = await run(store.commitCard(input()));
    writeFileSync(join(dir, "cards/welcome.html"), "local edit");
    await run(store.commitCard(input({ title: "Renamed", baseVersion: v1.baseVersion, idempotencyKey: "k2" })));
    expect(readFileSync(join(dir, "cards/welcome.html"), "utf8")).toBe("local edit");
  });

  it("moves the file when a card changes kind", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const v1 = await run(store.commitCard(input()));
    await run(
      store.commitCard(input({ kind: "md", content: "# hi", baseVersion: v1.baseVersion, idempotencyKey: "k2" })),
    );
    expect(readFileSync(join(dir, "cards/welcome.md"), "utf8")).toBe("# hi");
    expect(() => readFileSync(join(dir, "cards/welcome.html"))).toThrow();
  });

  it("assigns monotonic mark ids and saves marks with the next seq", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    expect(await run(store.nextMarkId())).toBe("m1");
    expect(await run(store.nextMarkId())).toBe("m2");
    const saved = await run(store.saveMark(markDraft("m1")));
    expect(saved.seq).toBe(1);
    const resolved = await run(store.saveMark({ ...markDraft("m1"), status: "resolved" }));
    expect(resolved.seq).toBe(2);
    expect(await run(store.getMark(mid("m1")))).toEqual(resolved);
    expect(await run(store.getMark(mid("m9")))).toBeNull();
    expect((await run(store.snapshot())).marks).toEqual([resolved]);

    const reopened = await open(dir);
    expect(await run(reopened.nextMarkId())).toBe("m3");
    expect(await run(reopened.getMark(mid("m1")))).toEqual(resolved);
  });

  it("frees marks pinned to a removed object at their anchor in the removing commit, and survives reload", async () => {
    const dir = tempBoard();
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
    await run(store.saveMark(pinned("m1", "shape", "s1")));
    const onFrame = await run(store.saveMark(pinned("m2", "frame", "f1")));
    const ghost = await run(store.saveMark(pinned("m3", "shape", "ghost")));
    await run(store.saveMark({ ...markDraft("m4"), anchor: { x: 70, y: 9 } }));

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
  });

  it("keeps a sticky note's manual size across a reopen", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const saved = await run(store.saveMark({ ...markDraft("m1"), noteSize: { w: 340, h: 180 } }));
    const reopened = await open(dir);
    expect(await run(reopened.getMark(mid("m1")))).toEqual(saved);
    expect((await run(reopened.getMark(mid("m1"))))?.noteSize).toEqual({ w: 340, h: 180 });
  });

  it("sets the palette and returns the new seq", async () => {
    const store = await open();
    expect((await run(store.snapshot())).palette).toBe("night");
    expect(await run(store.setPalette("light", human))).toBe(1);
    expect(await run(store.snapshot())).toMatchObject({ palette: "light", seq: 1 });
  });

  it("seeds a fresh board with defaultPalette without overriding an existing board.json palette", async () => {
    const dir = tempBoard();
    const fresh = await run(makeGitBoardStore(dir, "peach"));
    expect((await run(fresh.snapshot())).palette).toBe("peach");
    await run(fresh.commitCard(input()));
    const reopened = await run(makeGitBoardStore(dir, "light"));
    expect((await run(reopened.snapshot())).palette).toBe("peach");
  });

  it("connects and disconnects one edge per commit, skipping no-ops, and survives reload", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const edge = { from: cid("a"), to: cid("b") };
    expect(await run(store.setEdge(edge, true, agent))).toEqual({ edges: [edge], seq: 1 });
    expect(await run(store.setEdge(edge, true, agent))).toEqual({ edges: [edge], seq: 1 });
    expect(await run(store.setEdge({ from: cid("a"), to: cid("c") }, false, agent))).toEqual({ edges: [edge], seq: 1 });
    expect((await run((await open(dir)).snapshot())).edges).toEqual([edge]);
    expect(await run(store.setEdge(edge, false, agent))).toEqual({ edges: [], seq: 2 });
    expect(gitLog(dir, "board.json")).toEqual(["disconnect a -> b", "connect a -> b"]);
  });

  it("restyles an edge in one commit and persists style, routing, color, and bend", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const edge = { from: cid("a"), to: cid("b") };
    await run(store.setEdge(edge, true, agent));
    const styled = { ...edge, style: "sketchy", routing: "elbow", color: "#2f3cff" } as const;
    expect(await run(store.setEdge(styled, true, agent))).toEqual({ edges: [styled], seq: 2 });
    const bent = { ...styled, routing: "curved", bend: { dx: 12, dy: -30 } } as const;
    expect(await run(store.setEdge(bent, true, human))).toEqual({ edges: [bent], seq: 3 });
    expect((await run((await open(dir)).snapshot())).edges).toEqual([bent]);
    expect(gitLog(dir, "board.json")).toEqual(["connect a -> b", "connect a -> b", "connect a -> b"]);
  });

  it("stores agent primitives in board.json and defaults to none for older boards", async () => {
    const dir = tempBoard();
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
    expect(await run(store.setAgentPrimitives([rect], agent))).toBe(1);
    expect((await run(store.snapshot())).agentPrimitives).toEqual([rect]);
    expect((await run((await open(dir)).snapshot())).agentPrimitives).toEqual([rect]);
    expect(gitLog(dir, "board.json")).toEqual(["canvas draw"]);
  });

  it("stores human canvas shapes and frames in board.json and defaults to none for older boards", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    expect(await run(store.snapshot())).toMatchObject({ canvasShapes: [], canvasFrames: [] });
    const ink = [{ id: "t1", kind: "text", seed: 1, x: 0, y: 0, text: "Persist me", size: 20 } as const];
    const frames = [{ id: "f1", name: "Sprint 1", x: 0, y: 0, w: 100, h: 80 }];
    expect(await run(store.setHumanCanvas(ink, frames, human))).toBe(1);
    expect(await run(store.snapshot())).toMatchObject({ seq: 1, canvasShapes: ink, canvasFrames: frames });
    expect(await run((await open(dir)).snapshot())).toMatchObject({ canvasShapes: ink, canvasFrames: frames });
    expect(gitLog(dir, "board.json")).toEqual(["canvas"]);
  });

  it("reads a snapshot only after writes already queued, so a reload sees the last save", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const ink = [{ id: "t1", kind: "text", seed: 1, x: 0, y: 0, text: "late", size: 20 } as const];
    const [seq, snap] = await run(
      Effect.all([store.setHumanCanvas(ink, [], human), store.snapshot()], { concurrency: "unbounded" }),
    );
    expect(snap).toMatchObject({ seq, canvasShapes: ink });
  });

  it("serializes concurrent writes into distinct seqs and commits", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const ids = ["a", "b", "c", "d", "e", "f"];
    const cards = await run(
      Effect.all(
        ids.map((id) => store.commitCard(input({ id: cid(id), idempotencyKey: id }))),
        { concurrency: "unbounded" },
      ),
    );
    expect(cards.map((c) => c.seq).toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(gitLog(dir, "cards")).toHaveLength(6);
    expect((await run(store.snapshot())).seq).toBe(6);
  });

  it("stamps submittedAt on selected marks in one git commit and reloads cleanly", async () => {
    const dir = tempBoard();
    const store = await open(dir);
    const { seq: _s1, ...m1 } = makeMark("m1", { author: human });
    const { seq: _s2, ...m2 } = makeMark("m2", { author: human });
    await run(store.saveMark(m1));
    await run(store.saveMark(m2));
    const seq = await run(store.submitMarks([mid("m1")], "2026-01-15T12:00:00.000Z", human));
    expect(seq).toBe(3);
    expect((await run(store.getMark(mid("m1"))))?.submittedAt).toBe("2026-01-15T12:00:00.000Z");
    expect((await run(store.getMark(mid("m2"))))?.submittedAt).toBeUndefined();
    const reloaded = await open(dir);
    expect((await run(reloaded.getMark(mid("m1"))))?.submittedAt).toBe("2026-01-15T12:00:00.000Z");
    expect(gitLog(dir, "board.json")[0]).toBe("submit review (1)");
  });
});
