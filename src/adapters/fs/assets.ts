import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Predicate } from "effect";
import type { StoredAsset } from "../../domain/assets.ts";
import { AssetStore, type AssetStoreShape } from "../../ports/assets.ts";
import { InternalError } from "../../ports/errors.ts";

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

const statAsset = async (dir: string, name: string): Promise<ReadonlyArray<StoredAsset>> => {
  const info = await stat(join(dir, name));
  return info.isFile() ? [{ name, bytes: info.size, accessedMs: info.mtimeMs }] : [];
};

/** Files under `dir`; the mtime doubles as the last-served time that LRU eviction orders by. */
export const makeAssetStore = (dir: string): AssetStoreShape => {
  const touch = (name: string) =>
    attempt(`cannot touch asset ${name}`, () =>
      unlessMissing(async () => {
        const now = new Date();
        await utimes(join(dir, name), now, now);
        return true;
      }, false),
    );
  return {
    read: (name) =>
      Effect.flatMap(
        attempt(`cannot read asset ${name}`, () => unlessMissing(() => readFile(join(dir, name)), null)),
        (bytes) => Effect.as(touch(name), bytes),
      ),
    touch,
    list: () =>
      attempt("cannot list assets", async () => {
        const names = await unlessMissing(() => readdir(dir), []);
        return (await Promise.all(names.map((name) => statAsset(dir, name)))).flat();
      }),
    write: (name, bytes) =>
      attempt(`cannot write asset ${name}`, async () => {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, name), bytes);
      }),
    remove: (name) => attempt(`cannot remove asset ${name}`, () => rm(join(dir, name), { force: true })),
  };
};

export const AssetStoreLayer = (dir: string): Layer.Layer<AssetStore> => Layer.succeed(AssetStore, makeAssetStore(dir));
