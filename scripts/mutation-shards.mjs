#!/usr/bin/env node
/**
 * Plans and runs balanced Fallow mutation shards for GitHub Actions matrix execution. Mutant timings come from
 * Fallow's results cache, which `--merge <dir>` rebuilds from the caches of all shards.
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { changedLines } from "./changed-lines.mjs";
import { mergeResults, planShards, shardDiff } from "./mutation-shards-lib.mjs";

const RESULTS = ".fallow/mutation/results.json";
const REPORT = ".fallow/mutation/last-report.json";

function runFallow(args, options) {
  const fallow = dirname(createRequire(import.meta.url).resolve("fallow/package.json"));
  return execFileSync(process.execPath, [join(fallow, "bin", "fallow"), "mutation", ...args], options);
}

function readResults(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function plan(scope, { diff, maxShards } = {}) {
  const raw = runFallow([...scope, "--plan", "--allow-side-effects", "--format", "json"], {
    input: diff,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const entries = existsSync(RESULTS) ? Object.entries(readResults(RESULTS).entries) : [];
  // Fallow runs a survivor or a timeout a second time to confirm it.
  const runs = ({ status }) => (status === "survived" || status === "timeout" ? 2 : 1);
  const durations = new Map(entries.map(([id, entry]) => [id, runs(entry) * entry.duration_ms]));
  return planShards(JSON.parse(raw), { durations, maxShards });
}

function runShard(shard, concurrency, timeBudget) {
  const dir = mkdtempSync(join(tmpdir(), "fallow-shard-"));
  const diffFile = join(dir, "shard.diff");
  try {
    writeFileSync(diffFile, shardDiff(shard));
    const verdicts = ["--verdicts", "mutation-verdicts.json"];
    const limits = ["--concurrency", concurrency, "--time-budget", timeBudget];
    runFallow(["--diff-file", diffFile, "--allow-side-effects", "--typecheck", ...verdicts, ...limits], {
      stdio: "inherit",
    });
    // Fallow exits 0 when time runs out, even with mutants left to test.
    const { completion, summary } = JSON.parse(readFileSync(REPORT, "utf8"));
    if (completion.reasons.includes("time-budget")) {
      throw new Error(`${summary.counts.pending} mutants not tested in ${timeBudget}. Re-run this job to continue.`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const { values } = parseArgs({
  options: {
    all: { type: "boolean", default: false },
    "changed-since": { type: "string", default: "origin/main" },
    "github-output": { type: "boolean", default: false },
    "run-shard": { type: "boolean", default: false },
    merge: { type: "string" },
    concurrency: { type: "string", default: "4" },
    "time-budget": { type: "string", default: "15m" },
  },
});

if (values["run-shard"]) {
  runShard(JSON.parse(process.env.SHARD_JSON), values.concurrency, values["time-budget"]);
} else if (values.merge) {
  const caches = globSync(join(values.merge, "**/results.json")).map(readResults);
  mkdirSync(dirname(RESULTS), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(mergeResults(caches)));
} else {
  // why: with ten shards, the slowest would run past the 80 minute time budget of a full run.
  const shards = values.all
    ? plan(["src"], { maxShards: 20 })
    : plan(["--diff-stdin"], { diff: shardDiff({ lines: changedLines(values["changed-since"], ".") }) });
  if (values["github-output"]) {
    appendFileSync(process.env.GITHUB_OUTPUT, `has_mutants=${shards.length > 0}\nshards=${JSON.stringify(shards)}\n`);
  }
  console.log(JSON.stringify(shards));
}
