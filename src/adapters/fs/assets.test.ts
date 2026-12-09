import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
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

  it("rejects path traversal and symlinks on read, write, touch, remove, and ignores symlinks and .tmp files on list", async () => {
    const outer = tempDir();
    const dir = join(outer, "assets");
    mkdirSync(dir);
    const secret = join(outer, "secret.txt");
    writeFileSync(secret, "top-secret");
    symlinkSync(secret, join(dir, "escape.png"));
    writeFileSync(join(dir, "a.png.1234567890abcdef.tmp"), "partial");
    writeFileSync(join(dir, "good.png"), "ok");

    const store = makeAssetStore(dir);
    expect((await run(store.list())).map((item) => item.name)).toEqual(["good.png"]);

    expect(await failure(store.read("escape.png"))).toMatchObject({
      _tag: "InternalError",
      message: "cannot read asset escape.png",
    });
    expect(await failure(store.touch("escape.png"))).toMatchObject({
      _tag: "InternalError",
      message: "cannot touch asset escape.png",
    });
    expect(await failure(store.write("escape.png", Buffer.from("overwrite")))).toMatchObject({
      _tag: "InternalError",
      message: "cannot write asset escape.png",
    });
    expect(readFileSync(secret, "utf8")).toBe("top-secret");

    for (const bad of ["../secret.txt", "sub/a.png", ".", "/etc/passwd"]) {
      expect((await failure(store.read(bad)))._tag, bad).toBe("InternalError");
      expect((await failure(store.write(bad, Buffer.from("x"))))._tag, bad).toBe("InternalError");
      expect((await failure(store.touch(bad)))._tag, bad).toBe("InternalError");
      expect((await failure(store.remove(bad)))._tag, bad).toBe("InternalError");
    }

    await run(store.write("fresh.png", Buffer.from("data")));
    expect(readdirSync(dir).filter((name) => name.startsWith("fresh.png."))).toEqual([]);
  });

  it("opens streamable assets with stable ETags, byte ranges, and debounced mtime updates", async () => {
    const dir = tempDir();
    let nowMs = Date.parse("2026-06-01T12:00:00.000Z");
    const store = makeAssetStore(dir, { now: () => nowMs, touchDebounceMs: 60_000 });
    writeFileSync(join(dir, "clip.mp4"), "0123456789");
    const initialMs = nowMs - 10_000;
    utimesSync(join(dir, "clip.mp4"), new Date(initialMs), new Date(initialMs));

    const opened = await run(store.open("clip.mp4"));
    expect(opened).not.toBeNull();
    expect(opened?.size).toBe(10);
    expect(opened?.etag).toBe('"clip.mp4-10"');
    // Within debounce window: neither open nor read bumps mtime.
    expect(Math.trunc(statSync(join(dir, "clip.mp4")).mtimeMs)).toBe(initialMs);
    expect(Buffer.from((await run(store.read("clip.mp4"))) ?? []).toString("utf8")).toBe("0123456789");
    expect(Math.trunc(statSync(join(dir, "clip.mp4")).mtimeMs)).toBe(initialMs);

    const readStream = async (stream: NodeJS.ReadableStream): Promise<string> => {
      const chunks: Array<Buffer> = [];
      for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    };
    expect(await readStream(opened!.stream())).toBe("0123456789");
    expect(await readStream(opened!.stream({ start: 2, end: 5 }))).toBe("2345");

    // At exact debounce boundary: read bumps mtime cleanly.
    nowMs = initialMs + 60_000;
    expect(Buffer.from((await run(store.read("clip.mp4"))) ?? []).toString("utf8")).toBe("0123456789");
    expect(Math.trunc(statSync(join(dir, "clip.mp4")).mtimeMs)).toBe(nowMs);

    // At exact debounce boundary on open: triggers non-blocking mtime bump.
    nowMs += 60_000;
    const boundaryOpen = await run(store.open("clip.mp4"));
    expect(boundaryOpen?.etag).toBe('"clip.mp4-10"');
    await expect.poll(() => Math.trunc(statSync(join(dir, "clip.mp4")).mtimeMs)).toBe(nowMs);

    // Strictly past debounce boundary on open: triggers non-blocking mtime bump too.
    nowMs += 65_000;
    expect((await run(store.open("clip.mp4")))?.etag).toBe('"clip.mp4-10"');
    await expect.poll(() => Math.trunc(statSync(join(dir, "clip.mp4")).mtimeMs)).toBe(nowMs);

    // Missing, directory, symlink, and traversal checks on open.
    expect(await run(store.open("missing.mp4"))).toBeNull();
    mkdirSync(join(dir, "folder.png"));
    expect((await failure(store.open("folder.png")))._tag).toBe("InternalError");
    symlinkSync(join(dir, "clip.mp4"), join(dir, "link.mp4"));
    expect((await failure(store.open("link.mp4")))._tag).toBe("InternalError");
    expect((await failure(store.open("../clip.mp4")))._tag).toBe("InternalError");
  });
});
