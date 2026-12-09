import { lstat, mkdir, readdir, readFile, rm, utimes } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Effect, Layer, Predicate } from "effect";
import type { StoredAsset } from "../../domain/assets.ts";
import { AssetStore, type AssetStoreShape } from "../../ports/assets.ts";
import { InternalError } from "../../ports/errors.ts";
import { writeAtomicFile } from "./atomic.ts";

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

const assertNotSymlink = async (target: string): Promise<void> => {
  const info = await lstat(target);
  if (info.isSymbolicLink()) throw new Error(`refusing symlink asset: ${target}`);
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

/** Files under `dir`; the mtime doubles as the last-served time that LRU eviction orders by. */
export const makeAssetStore = (dir: string): AssetStoreShape => {
  const touch = (name: string) =>
    attempt(`cannot touch asset ${name}`, () =>
      unlessMissing(async () => {
        const target = resolveAssetPath(dir, name);
        await assertNotSymlink(target);
        const now = new Date();
        await utimes(target, now, now);
        return true;
      }, false),
    );
  return {
    read: (name) =>
      Effect.flatMap(
        attempt(`cannot read asset ${name}`, () =>
          unlessMissing(async () => {
            const target = resolveAssetPath(dir, name);
            await assertNotSymlink(target);
            return await readFile(target);
          }, null),
        ),
        (bytes) => Effect.as(touch(name), bytes),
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
