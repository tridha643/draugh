import { randomBytes } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

/**
 * Atomically writes `data` to `path` via a cryptographically unique `.tmp` sibling (`flag: "wx"`),
 * preventing cross-process `.tmp` clobber races and symlink following at the temp path.
 */
export const writeAtomicFile = async (path: string, data: string | Uint8Array): Promise<void> => {
  const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, data, { flag: "wx" });
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp).catch(() => undefined);
    throw err;
  }
};
