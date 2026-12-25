/** Pure helpers for planning Fallow mutation shards of equal expected run time and merging their results. */

/**
 * Expected run time of a mutant that no earlier run timed. A mutant outside a function runs at module load, so every
 * test that imports the module covers it. The constants fit the timings of 2,205 mutants of this repository.
 */
function estimateMs(mutant, testFileCount) {
  return (mutant.function ? 600 : 4500) * (1 + testFileCount / 15);
}

/** Run time of each mutant beyond its recorded test time, mostly loading its test files. */
const OVERHEAD_MS = 800;

/** GitHub runs at most 20 jobs at once on a Free account. Half of them stay free for other pull requests. */
const MAX_SHARDS = 10;

/** Mutant time per shard, which four workers share. Setup takes about 25 seconds, so smaller shards gain little. */
const TARGET_MS = 30_000;

/**
 * Splits the planned mutants of a `fallow mutation --plan --format json` payload into shards of equal expected run
 * time. Mutants of one file, and of files in one directory, share test files, so each shard takes a contiguous run of
 * lines in path order. Mutants on one line stay together. `durations` maps mutant ids to their milliseconds in an
 * earlier run.
 */
export function planShards(plan, { durations = new Map(), maxShards = MAX_SHARDS, targetMs = TARGET_MS } = {}) {
  const testFileCounts = new Map(plan.files.map((file) => [file.path, file.static_test_files.length]));
  const lines = new Map();
  for (const mutant of plan.mutants) {
    if (mutant.disposition !== "planned") continue;
    const key = `${mutant.file}:${mutant.line}`;
    const line = lines.get(key) ?? { file: mutant.file, line: mutant.line, count: 0, ms: 0 };
    line.count += 1;
    line.ms +=
      OVERHEAD_MS + (durations.get(mutant.mutant_id) ?? estimateMs(mutant, testFileCounts.get(mutant.file) ?? 0));
    lines.set(key, line);
  }
  const inOrder = [...lines.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const total = inOrder.reduce((sum, line) => sum + line.ms, 0);
  const shardMs = total / Math.min(maxShards, Math.ceil(total / targetMs));

  const shards = [];
  let done = 0;
  for (const { file, line, count, ms } of inOrder) {
    const shard = (shards[Math.floor((done + ms / 2) / shardMs)] ??= { count: 0, lines: {} });
    shard.count += count;
    (shard.lines[file] ??= []).push(line);
    done += ms;
  }
  const used = shards.filter(Boolean);
  return used.map(({ count, lines: files }, index) => ({ id: `${index + 1}/${used.length}`, count, lines: files }));
}

/** Writes a shard as a unified diff that adds its lines, which limits `fallow mutation --diff-file` to them. */
export function shardDiff(shard) {
  return Object.entries(shard.lines)
    .map(([file, lines]) => {
      const hunks = [...lines].sort((a, b) => a - b).map((line) => `@@ -0,0 +${line} @@\n+\n`);
      return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${hunks.join("")}`;
    })
    .join("");
}

/** Fallow exits 0 with mutants left to test, when its time runs out or one mutant passes its own time cap. */
export function requireAllTested({ completion, summary }) {
  const { pending } = summary.counts;
  if (pending > 0) {
    throw new Error(`${pending} mutants not tested (${completion.reasons.join(", ")}). Re-run this job to continue.`);
  }
}

/**
 * Merges the parsed `results.json` caches of all shards. Each run stamps the entries it used with a new `generation`,
 * so the shard that ran a mutant wins over shards that only carried its earlier result.
 */
export function mergeResults(caches) {
  const merged = { ...caches[0], entries: {} };
  for (const { generation, entries } of caches) {
    merged.generation = Math.max(merged.generation, generation);
    for (const [id, entry] of Object.entries(entries)) {
      if (entry.generation > (merged.entries[id]?.generation ?? 0)) merged.entries[id] = entry;
    }
  }
  return merged;
}
