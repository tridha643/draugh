import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect } from "vitest";

// why: a Draugh that serves this checkout during the run also trips this check, so rerun while its board is idle.
const LIVE_BOARD_DIR = resolve(import.meta.dirname, "..", ".board");

const GONE = { size: -1, mtimeMs: -1 };

const filePrint = (path: string): string => {
  const { size, mtimeMs } = statSync(path, { throwIfNoEntry: false }) ?? GONE;
  return `${path}:${size}:${mtimeMs}`;
};

const filePrints = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.name !== ".git")
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? filePrints(path) : [filePrint(path)];
    });

const liveBoardPrint = (): string => (existsSync(LIVE_BOARD_DIR) ? filePrints(LIVE_BOARD_DIR).join("\n") : "absent");

const before = liveBoardPrint();
const isolated = mkdtempSync(join(tmpdir(), "draugh-test-board-"));
process.env["DESK_BOARD_DIR"] = isolated;

afterAll(() => {
  rmSync(isolated, { recursive: true, force: true });
  expect(liveBoardPrint(), `a test touched the live board at ${LIVE_BOARD_DIR}`).toBe(before);
});

// why: tla rebuilds its JavaScript model, 8 CPU seconds per test file, when it finds globals that Node doesn't have.
const { getOwnPropertyNames } = Object;
Object.getOwnPropertyNames = (object: unknown) =>
  getOwnPropertyNames(object).filter((name) => object !== globalThis || !name.startsWith("__vitest_"));
