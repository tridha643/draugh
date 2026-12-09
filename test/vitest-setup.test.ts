import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeDeskEnv } from "../src/domain/env.ts";

const root = resolve(import.meta.dirname, "..");

describe("vitest setup", () => {
  it("points DESK_BOARD_DIR at an isolated temp directory, never the checkout's live .board/", () => {
    const { boardDir } = decodeDeskEnv({ DESK_BOARD_DIR: process.env["DESK_BOARD_DIR"] }, root);
    expect(boardDir.startsWith(resolve(tmpdir()))).toBe(true);
    expect(boardDir.startsWith(decodeDeskEnv({}, root).boardDir)).toBe(false);
  });
});
