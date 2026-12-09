import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeAtomicFile } from "./atomic.ts";

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-atomic-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("adapters/fs/atomic", () => {
  it("atomically writes via unique temp files and leaves no .tmp artifacts behind", async () => {
    const dir = tempDir();
    const target = join(dir, "state.json");
    await Promise.all([writeAtomicFile(target, "one"), writeAtomicFile(target, "two")]);
    expect(["one", "two"]).toContain(readFileSync(target, "utf8"));
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  it("removes its unique temp file when rename fails", async () => {
    const dir = tempDir();
    const target = join(dir, "blocked");
    mkdirSync(join(target, "child"), { recursive: true });
    await expect(writeAtomicFile(target, "payload")).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(["blocked"]);
  });
});
