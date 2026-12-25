/** Batching and verdict-cache helpers for parallel TLA+ model checking. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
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

/** Splits lockfile text into the package names it mentions, dropping any version. */
const packageNames = (text) => text.split(/['"\s:(){},]/).map((token) => token.replace(/(?<=.)@.*/, ""));

/**
 * Maps each package in pnpm lockfile text to its entries there, for every locked version. Each direct dependency an
 * importer lists becomes an entry under its name after a space, as only code importing it directly resolves through it.
 */
export function lockEntries(lock) {
  const entries = new Map();
  for (const section of lock.split(/^ {2}(?=\S)/m)) {
    const importer = / {8}specifier:/.test(section);
    for (const entry of importer ? section.split(/^(?= {6}\S)/m) : [section]) {
      const name = `${importer ? " " : ""}${packageNames(entry).find(Boolean)}`;
      entries.set(name, [...(entries.get(name) ?? []), entry]);
    }
  }
  return entries;
}

/**
 * Returns the lockfile entries of every package in `names`, the importer entries of those names and the entries of
 * every package those entries mention.
 */
export function lockedPackages(entries, names) {
  const seen = new Set(names.flatMap((name) => [name, ` ${name}`]).filter((name) => entries.has(name)));
  for (const name of seen) {
    for (const mentioned of packageNames(entries.get(name).join())) if (entries.has(mentioned)) seen.add(mentioned);
  }
  return [...seen].sort().flatMap((name) => entries.get(name));
}

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const importTargets = (base) =>
  [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].filter(isFile);

/** Lists the first path segment, or two after an `@`, of every quoted text without spaces. */
const quotedPackages = (source) =>
  Array.from(source.matchAll(/["'`](?=([^"'`\s]+)["'`])/g), ([, text]) =>
    text.split("/", text.startsWith("@") ? 2 : 1).join("/"),
  );

/**
 * Hashes `salt` plus a model, every file it can reach and the lockfile entries of `tla` and every package those files
 * use. Any quoted relative path or locked package name counts as an import, so this may include too much but never too
 * little. Returns null when a path does not resolve, and the model must then be checked.
 */
export function modelKey(model, salt, locked) {
  const hash = createHash("sha256").update(salt);
  const seen = new Set([resolve(model)]);
  const packages = ["tla"];
  for (const file of seen) {
    const source = readFileSync(file, "utf8");
    hash.update(`\0${source.length}\0${source}`);
    packages.push(...quotedPackages(source));
    for (const [, path] of source.matchAll(/["'`](\.\.?\/[^"'`\n]+)["'`]/g)) {
      const found = importTargets(resolve(dirname(file), path));
      if (found.length === 0) return null;
      for (const target of found) seen.add(target);
    }
  }
  return hash.update(JSON.stringify(lockedPackages(locked, packages))).digest("hex");
}

/** Reads the keys of models that passed. A missing or damaged file means no model has passed yet. */
export function readVerdicts(file) {
  try {
    return new Set(JSON.parse(readFileSync(file)));
  } catch {
    return new Set();
  }
}

/** Saves `current` after the newest verdicts already there, which may belong to other worktrees. */
export function saveVerdicts(file, current) {
  const others = readVerdicts(file).difference(new Set(current));
  const draft = `${file}.${process.pid}`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(draft, JSON.stringify([...others, ...current].slice(-1_000)));
    // A rename keeps other worktrees from reading half a file.
    renameSync(draft, file);
  } catch (error) {
    console.warn(`The next run checks these models again: ${error.message}`);
  }
}
