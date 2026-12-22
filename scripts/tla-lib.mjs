/** Batching and verdict-cache helpers for parallel TLA+ model checking. */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Splits files into solo heavy items plus fixed-size batches for the remaining small items. */
export function buildBatches(files, workers, chunkSize = 4) {
  const soloCount = Math.min(files.length, Math.max(workers * 2, 8));
  const rest = files.slice(soloCount);
  const grouped = Array.from({ length: Math.ceil(rest.length / chunkSize) }, (_, index) =>
    rest.slice(index * chunkSize, (index + 1) * chunkSize),
  );
  return [...files.slice(0, soloCount).map((file) => [file]), ...grouped];
}

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/**
 * Hashes `salt` plus a model and every file it can reach. Any quoted relative path counts as an import, so this may
 * include too much but never too little. Returns null when a path does not resolve, and the model must then be checked.
 */
export function modelKey(model, salt) {
  const hash = createHash("sha256").update(salt);
  const seen = new Set([resolve(model)]);
  for (const file of seen) {
    const source = readFileSync(file, "utf8");
    hash.update(`\0${source.length}\0${source}`);
    for (const [, path] of source.matchAll(/["'`](\.\.?\/[^"'`\n]+)["'`]/g)) {
      const base = resolve(dirname(file), path);
      const found = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].filter(isFile);
      if (found.length === 0) return null;
      for (const target of found) seen.add(target);
    }
  }
  return hash.digest("hex");
}
