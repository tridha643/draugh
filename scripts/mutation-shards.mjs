#!/usr/bin/env node
/**
 * Plans and runs balanced Fallow mutation shards for GitHub Actions matrix execution.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { planShards, shardArgs } from "./mutation-shards-lib.mjs";

const require = createRequire(import.meta.url);
const fallowBin = join(dirname(require.resolve("fallow/package.json")), "bin", "fallow");

function runFallowPlan(mode, changedSince) {
  const args =
    mode === "all"
      ? ["mutation", "src", "--plan", "--allow-side-effects", "--format", "json"]
      : ["mutation", "--plan", "--changed-since", changedSince, "--allow-side-effects", "--format", "json"];
  const raw = execFileSync(process.execPath, [fallowBin, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

const { values } = parseArgs({
  options: {
    all: { type: "boolean", default: false },
    "changed-since": { type: "string", default: "origin/main" },
    "max-shards": { type: "string" },
    "target-per-shard": { type: "string" },
    "github-output": { type: "boolean", default: false },
    "run-shard": { type: "boolean", default: false },
    concurrency: { type: "string", default: "4" },
  },
});

if (values["run-shard"]) {
  const shard = JSON.parse(process.env.SHARD_JSON);
  const args = shardArgs(shard, {
    changedSince: values["changed-since"],
    concurrency: Number(values.concurrency),
  });
  execFileSync(process.execPath, [fallowBin, ...args], { stdio: "inherit" });
} else {
  const mode = values.all ? "all" : "changed";
  const result = planShards(runFallowPlan(mode, values["changed-since"]), {
    mode,
    maxShards: values["max-shards"] ? Number(values["max-shards"]) : undefined,
    targetPerShard: values["target-per-shard"] ? Number(values["target-per-shard"]) : undefined,
  });
  if (values["github-output"] && process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `has_mutants=${result.hasMutants}\ntotal=${result.total}\nshards=${JSON.stringify(result.shards)}\n`,
    );
  }
  console.log(JSON.stringify(result));
}
