import { createReadStream, type Stats } from "node:fs";
import { lstat, mkdir, readdir, readFile, rm, utimes } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Effect, Layer, Predicate } from "effect";
import type { AssetByteRange, AssetContent, StoredAsset } from "../../domain/assets.ts";
import { AssetStore, type AssetStoreShape } from "../../ports/assets.ts";
import { InternalError } from "../../ports/errors.ts";
import { writeAtomicFile } from "./atomic.ts";

/** Minimum interval between LRU `utimes()` bumps on repeated reads of the same asset. */
const DEFAULT_TOUCH_DEBOUNCE_MS = 60_000;

export interface AssetStoreOptions {
  readonly now?: () => number;
  readonly touchDebounceMs?: number;
}

const attempt = <A>(message: string, run: () => Promise<A>): Effect.Effect<A, InternalError> =>
  Effect.tryPromise({ try: run, catch: (cause) => new InternalError({ message, cause }) });

const isMissing = (err: unknown): boolean => Predicate.hasProperty(err, "code") && err.code === "ENOENT";

/** `fallback` when the path does not exist; every other filesystem error still fails. */
const unlessMissing = async <A>(run: () => Promise<A>, fallback: A): Promise<A> => {
  try {
    return await run();
  } catch (err) {
    if (isMissing(err)) return fallback;
    throw err;
  }
};

/** Resolves `name` as a direct child of `dir`, refusing traversal (`..`), nested paths, or root itself. */
const resolveAssetPath = (dir: string, name: string): string => {
  const root = resolve(dir);
  const target = resolve(root, name);
  if (dirname(target) !== root) {
    throw new Error(`asset path escapes root: ${name}`);
  }
  return target;
};

const assertRegularFile = async (target: string): Promise<Stats> => {
  const info = await lstat(target);
  if (info.isSymbolicLink()) throw new Error(`refusing symlink asset: ${target}`);
  if (!info.isFile()) throw new Error(`asset is not a regular file: ${target}`);
  return info;
};

const statAsset = async (dir: string, name: string): Promise<ReadonlyArray<StoredAsset>> => {
  if (name.endsWith(".tmp")) return [];
  const info = await lstat(join(dir, name));
  return info.isFile() ? [{ name, bytes: info.size, accessedMs: info.mtimeMs }] : [];
};

const writeAtomicAsset = async (dir: string, name: string, bytes: Uint8Array): Promise<void> => {
  const target = resolveAssetPath(dir, name);
  await mkdir(dir, { recursive: true });
  const existing = await unlessMissing(() => lstat(target), null);
  if (existing?.isSymbolicLink() === true) throw new Error(`refusing to overwrite symlink asset: ${name}`);
  await writeAtomicFile(target, bytes);
};

const openAssetStream = (target: string, range?: AssetByteRange): NodeJS.ReadableStream =>
  createReadStream(target, range === undefined ? undefined : { start: range.start, end: range.end });

/** Files under `dir`; the mtime doubles as the last-served time that LRU eviction orders by. */
export const makeAssetStore = (dir: string, options: AssetStoreOptions = {}): AssetStoreShape => {
  const now = options.now ?? Date.now;
  const touchDebounceMs = options.touchDebounceMs ?? DEFAULT_TOUCH_DEBOUNCE_MS;
  const bumpMtime = (target: string, ms: number): Promise<void> => {
    const stamp = new Date(ms);
    return utimes(target, stamp, stamp);
  };
  const touch = (name: string) =>
    attempt(`cannot touch asset ${name}`, () =>
      unlessMissing(async () => {
        const target = resolveAssetPath(dir, name);
        await assertRegularFile(target);
        await bumpMtime(target, now());
        return true;
      }, false),
    );
  return {
    read: (name) =>
      attempt(`cannot read asset ${name}`, () =>
        unlessMissing(async () => {
          const target = resolveAssetPath(dir, name);
          const info = await assertRegularFile(target);
          const bytes = await readFile(target);
          const currentMs = now();
          if (currentMs - info.mtimeMs >= touchDebounceMs) await bumpMtime(target, currentMs);
          return bytes;
        }, null),
      ),
    open: (name) =>
      attempt(`cannot read asset ${name}`, () =>
        unlessMissing(async (): Promise<AssetContent> => {
          const target = resolveAssetPath(dir, name);
          const info = await assertRegularFile(target);
          const currentMs = now();
          if (currentMs - info.mtimeMs >= touchDebounceMs) {
            bumpMtime(target, currentMs).catch(() => undefined);
          }
          return {
            size: info.size,
            etag: `"${name}-${info.size}"`,
            stream: (range) => openAssetStream(target, range),
          };
        }, null),
      ),
    touch,
    list: () =>
      attempt("cannot list assets", async () => {
        const names = await unlessMissing(() => readdir(dir), []);
        return (await Promise.all(names.map((name) => statAsset(dir, name)))).flat();
      }),
    write: (name, bytes) => attempt(`cannot write asset ${name}`, () => writeAtomicAsset(dir, name, bytes)),
    remove: (name) =>
      attempt(`cannot remove asset ${name}`, async () => {
        const target = resolveAssetPath(dir, name);
        await rm(target, { force: true });
      }),
  };
};

export const AssetStoreLayer = (dir: string): Layer.Layer<AssetStore> => Layer.succeed(AssetStore, makeAssetStore(dir));
