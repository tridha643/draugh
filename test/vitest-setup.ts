import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect } from "vitest";

/**
 * The board a running Draugh serves from this checkout; no test may create or change it. A Draugh that is
 * serving this checkout and writing during the run also trips the check, so rerun while its board is idle.
 */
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

/** Every file under the live board with its size and mtime, or `"absent"`. */
const liveBoardPrint = (): string => (existsSync(LIVE_BOARD_DIR) ? filePrints(LIVE_BOARD_DIR).join("\n") : "absent");

const before = liveBoardPrint();
const isolated = mkdtempSync(join(tmpdir(), "draugh-test-board-"));
process.env["DESK_BOARD_DIR"] = isolated;

afterAll(() => {
  rmSync(isolated, { recursive: true, force: true });
  expect(liveBoardPrint(), `a test touched the live board at ${LIVE_BOARD_DIR}`).toBe(before);
});
