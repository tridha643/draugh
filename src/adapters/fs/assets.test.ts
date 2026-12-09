import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { makeAssetStore } from "./assets.ts";

const dirs: Array<string> = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-asset-store-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
const failure = <A, E>(effect: Effect.Effect<A, E>): Promise<E> => Effect.runPromise(Effect.flip(effect));
const LONG_AGO = new Date("2020-01-01T00:00:00Z");

describe("adapters/fs/assets", () => {
  it("lists nothing before the directory exists, then writes, lists, and removes files", async () => {
    const dir = join(tempDir(), "nested", "assets");
    const store = makeAssetStore(dir);
    expect(await run(store.list())).toEqual([]);
    await run(store.write("a.png", Buffer.from("aaaa")));
    expect(readFileSync(join(dir, "a.png"), "utf8")).toBe("aaaa");
    mkdirSync(join(dir, "subdir"));
    expect(await run(store.list())).toEqual([
      { name: "a.png", bytes: 4, accessedMs: statSync(join(dir, "a.png")).mtimeMs },
    ]);
    await run(store.remove("a.png"));
    await run(store.remove("a.png"));
    expect(await run(store.list())).toEqual([]);
  });

  it("reads and touches files, bumping their mtime as the LRU clock", async () => {
    const dir = tempDir();
    const store = makeAssetStore(dir);
    writeFileSync(join(dir, "a.png"), "aaaa");
    writeFileSync(join(dir, "b.png"), "bb");
    utimesSync(join(dir, "a.png"), LONG_AGO, LONG_AGO);
    utimesSync(join(dir, "b.png"), LONG_AGO, LONG_AGO);
    expect(Buffer.from((await run(store.read("a.png"))) ?? []).toString("utf8")).toBe("aaaa");
    expect(statSync(join(dir, "a.png")).mtimeMs).toBeGreaterThan(LONG_AGO.getTime());
    expect(await run(store.touch("b.png"))).toBe(true);
    expect(statSync(join(dir, "b.png")).mtimeMs).toBeGreaterThan(LONG_AGO.getTime());
    expect(await run(store.read("missing.png"))).toBeNull();
    expect(await run(store.touch("missing.png"))).toBe(false);
  });

  it("fails with InternalError on filesystem errors other than a missing file", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "folder.png"));
    const store = makeAssetStore(dir);
    expect(await failure(store.read("folder.png"))).toMatchObject({
      _tag: "InternalError",
      message: "cannot read asset folder.png",
    });
    const fileAsDir = join(dir, "plain");
    writeFileSync(fileAsDir, "x");
    const blocked = makeAssetStore(fileAsDir);
    expect(await failure(blocked.list())).toMatchObject({ _tag: "InternalError", message: "cannot list assets" });
    expect(await failure(blocked.write("a.png", Buffer.from("a")))).toMatchObject({
      message: "cannot write asset a.png",
    });
    expect(await failure(blocked.touch("a.png"))).toMatchObject({ message: "cannot touch asset a.png" });
    expect(await failure(blocked.read("a.png"))).toMatchObject({ message: "cannot read asset a.png" });
    expect(await failure(makeAssetStore(join(fileAsDir, "x")).remove("a.png"))).toMatchObject({
      message: "cannot remove asset a.png",
    });
  });
});
