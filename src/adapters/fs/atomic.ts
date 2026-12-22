import { randomBytes } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

// why: a random name and `wx` keep another process or a planted symlink from redirecting the write.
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
