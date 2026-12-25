import { describe, expect, it } from "vitest";
import { mergeResults, planShards, requireAllTested, shardDiff } from "./mutation-shards-lib.mjs";

/** Builds a plan from `[file, line, mutant count, function]` rows, with every file reached by `testFiles` tests. */
const makePlan = (rows, testFiles = 0) => ({
  files: [...new Set(rows.map(([path]) => path))].map((path) => ({
    path,
    static_test_files: Array.from({ length: testFiles }, (_, i) => `t-${i}.test.ts`),
  })),
  mutants: rows.flatMap(([file, line, count, fn = "run"]) =>
    Array.from({ length: count }, (_, i) => ({
      mutant_id: `${file}:${line}:${i}`,
      file,
      line,
      function: fn ?? undefined,
      disposition: "planned",
    })),
  ),
});

const linesOf = (shards) =>
  shards.flatMap((shard) =>
    Object.entries(shard.lines).flatMap(([file, lines]) => lines.map((line) => `${file}:${line}`)),
  );

describe("scripts/mutation-shards", () => {
  it("fails a shard that leaves mutants untested for any reason", () => {
    const report = (pending, ...reasons) => ({ completion: { reasons }, summary: { counts: { pending } } });
    expect(() => requireAllTested(report(0))).not.toThrow();
    expect(() => requireAllTested(report(1, "mutant-time-cap"))).toThrow(
      "1 mutants not tested (mutant-time-cap). Re-run this job to continue.",
    );
    expect(() => requireAllTested(report(3, "time-budget", "mutant-time-cap"))).toThrow("(time-budget, mutant-time-cap)");
  });

  it("returns no shards when nothing is planned", () => {
    const plan = makePlan([["src/a.ts", 1, 1]]);
    plan.mutants[0].disposition = "pruned_dead_code";
    expect(planShards(plan)).toEqual([]);
  });

  it("keeps a small change in one shard", () => {
    const plan = makePlan([
      ["src/a.ts", 3, 2],
      ["src/b.ts", 7, 1],
    ]);
    expect(planShards(plan)).toEqual([{ id: "1/1", count: 3, lines: { "src/a.ts": [3], "src/b.ts": [7] } }]);
  });

  it("puts every line in exactly one shard, even when one file holds them all", () => {
    const rows = Array.from({ length: 300 }, (_, i) => ["src/a.ts", i + 1, 1 + (i % 4)]);
    const plan = makePlan(rows);
    const shards = planShards(plan, { maxShards: 7, targetMs: 1 });
    expect(shards).toHaveLength(7);
    expect(linesOf(shards).sort()).toEqual(rows.map(([file, line]) => `${file}:${line}`).sort());
    expect(shards.reduce((sum, shard) => sum + shard.count, 0)).toBe(plan.mutants.length);
    const counts = shards.map((shard) => shard.count);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(4);
  });

  it("cuts the path-ordered lines into runs of equal recorded time", () => {
    const plan = makePlan([
      ...Array.from({ length: 9 }, (_, i) => ["src/b.ts", 9 - i, 1]),
      ...Array.from({ length: 3 }, (_, i) => ["src/a.ts", i + 1, 1]),
    ]);
    const durations = new Map(
      plan.mutants.map(({ mutant_id: id, file }) => [id, file === "src/a.ts" ? 30_000 : 10_000]),
    );
    expect(planShards(plan, { durations, targetMs: 100_000 })).toEqual([
      { id: "1/2", count: 3, lines: { "src/a.ts": [1, 2, 3] } },
      { id: "2/2", count: 9, lines: { "src/b.ts": [1, 2, 3, 4, 5, 6, 7, 8, 9] } },
    ]);
  });

  it("expects mutants that run at module load, or that many test files reach, to be slower", () => {
    const shardCount = (fn, testFiles) =>
      planShards(
        makePlan(
          Array.from({ length: 100 }, (_, i) => ["src/a.ts", i, 1, fn]),
          testFiles,
        ),
        { targetMs: 240_000 },
      ).length;
    expect(shardCount("run", 0)).toBe(1);
    expect(shardCount("run", 45)).toBe(2);
    expect(shardCount(null, 0)).toBe(3);
  });

  it("leaves half of the 20 jobs GitHub runs at once to other pull requests", () => {
    const plan = makePlan(Array.from({ length: 5_000 }, (_, i) => ["src/a.ts", i + 1, 1]));
    expect(planShards(plan)).toHaveLength(10);
  });

  it("scopes Fallow to the shard's lines with a diff", () => {
    expect(shardDiff({ lines: { "src/a.ts": [12, 3], "src/b.ts": [1] } })).toBe(
      [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -0,0 +3 @@",
        "+",
        "@@ -0,0 +12 @@",
        "+",
        "diff --git a/src/b.ts b/src/b.ts",
        "--- a/src/b.ts",
        "+++ b/src/b.ts",
        "@@ -0,0 +1 @@",
        "+",
        "",
      ].join("\n"),
    );
  });

  it("merges shard results, keeping the entry of the shard that ran each mutant last", () => {
    const entry = (generation, status) => ({ generation, status });
    const cache = (a, b) => ({ format_version: 11, generation: 2, entries: { a, b, both: entry(2, "killed") } });
    const first = cache(entry(2, "killed"), entry(1, "survived"));
    const second = cache(entry(1, "survived"), entry(2, "killed"));
    const merged = cache(entry(2, "killed"), entry(2, "killed"));
    expect(mergeResults([first, second])).toEqual(merged);
    expect(mergeResults([second, first])).toEqual(merged);
    expect(mergeResults([first, second]).entries.both).toBe(first.entries.both);
  });
});
