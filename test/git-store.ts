/** Shared fixtures for the `GitBoardStore` adapter tests. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { MarkRecord } from "../src/domain/board.ts";
import type { CommitCardInput, GitBoardStoreShape } from "../src/ports/git-store.ts";
import { makeGitBoardStore } from "../src/adapters/git/store.ts";
import { cid, iid, mid } from "./fakes.ts";

export const agent = iid("codex@vps-1");
export const human = iid("tri@mac");

/** Runs `fn` against its own fresh temp board directory and removes it afterwards, so no test shares or leaks a board. */
export const withTempBoard = async <A>(fn: (dir: string) => Promise<A>): Promise<A> => {
  const dir = mkdtempSync(join(tmpdir(), "desk-git-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
export const open = (dir: string): Promise<GitBoardStoreShape> => run(makeGitBoardStore(dir));
export const gitLog = (dir: string, path: string): ReadonlyArray<string> =>
  execFileSync("git", ["-C", dir, "log", "--format=%s", "--", path], { encoding: "utf8" }).trim().split("\n");

export const input = (overrides: Partial<CommitCardInput> = {}): CommitCardInput => ({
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

export const markDraft = (id: string): Omit<MarkRecord, "seq"> => ({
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

export const errorOf = <A, E>(effect: Effect.Effect<A, E>): Promise<E> => run(Effect.flip(effect));

export const gitConfig = (dir: string, key: string): string =>
  execFileSync("git", ["-C", dir, "config", key], { encoding: "utf8" }).trim();
