#!/usr/bin/env node
/**
 * Runs TLA-ts models in parallel across worker slots while batching small models
 * to amortize `tla-ts` startup cost. Equivalent to `tla 'models/*.tla.ts' -noTE`.
 *
 * Models that already passed with identical inputs are skipped. Every worktree shares the verdicts in
 * `~/.cache/draugh/tla.json`, or the file `TLA_CACHE` names. An empty `TLA_CACHE` checks every model. `--pending` only
 * reports whether any model still needs checking, and runs without node_modules.
 */
import { spawn } from "node:child_process";
import { appendFileSync, globSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildBatches, lockEntries, modelKey, readVerdicts, saveVerdicts } from "./tla-lib.mjs";

function runBatch(batch, flags) {
  const require = createRequire(import.meta.url);
  const tlaCli = join(dirname(require.resolve("tla/package.json")), "dist", "cli.js");
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(process.execPath, [tlaCli, ...batch, ...flags], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("close", (code) => {
      resolve({ batch, code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

const args = process.argv.slice(2).filter((arg) => arg !== "--pending");
const extraFlags = args.filter((arg) => arg.startsWith("-"));
const explicitFiles = args.filter((arg) => !arg.startsWith("-"));
const files =
  explicitFiles.length > 0
    ? explicitFiles
    : globSync("models/*.tla.ts").sort((a, b) => statSync(b).size - statSync(a).size);

if (files.length === 0) {
  console.error("No TLA-ts models found.");
  process.exit(1);
}

const flags = extraFlags.length > 0 ? extraFlags : ["-noTE"];
const cacheFile = process.env.TLA_CACHE ?? join(homedir(), ".cache/draugh/tla.json");
const keys = new Map();
let keyOf = () => null;
const verdicts = readVerdicts(cacheFile);
if (cacheFile) {
  const shared = ["tsconfig.json", "web/tsconfig.json", "scripts/tla.mjs", "scripts/tla-lib.mjs"];
  const salt = JSON.stringify([process.version, flags, shared.map((file) => readFileSync(file, "utf8"))]);
  const locked = lockEntries(["pnpm-lock.yaml", "web/pnpm-lock.yaml"].map((file) => readFileSync(file, "utf8")).join("\n"));
  keyOf = (file) => modelKey(file, salt, locked);
  for (const file of files) keys.set(file, keyOf(file));
}
const pending = files.filter((file) => !verdicts.has(keys.get(file)));

if (process.argv.includes("--pending")) {
  console.log(`${pending.length} of ${files.length} TLA-ts model(s) need checking.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pending=${pending.length > 0}\n`);
  process.exit(0);
}

const requested = Number(process.env.TLA_WORKERS);
const workers = Math.max(
  1,
  Math.min(pending.length, requested > 0 ? Math.floor(requested) : Math.min(availableParallelism(), 8)),
);
const batches = buildBatches(pending, workers);

let next = 0;
let passed = 0;
const failures = [];
const started = performance.now();

// why: a model edited during the run may have passed in a different version than its key names.
const isUnedited = (file) => keyOf(file) === keys.get(file);

const worker = async () => {
  while (next < batches.length) {
    const batch = batches[next++];
    const result = await runBatch(batch, flags);
    if (result.code === 0) {
      passed += batch.length;
      for (const file of batch.filter(isUnedited)) verdicts.add(keys.get(file));
    } else failures.push(result);
  }
};

await Promise.all(Array.from({ length: workers }, worker));
const elapsed = ((performance.now() - started) / 1000).toFixed(2);

if (cacheFile) {
  const current = [...keys.values()].filter((key) => key !== null && verdicts.has(key));
  saveVerdicts(cacheFile, current);
}

if (failures.length > 0) {
  for (const failure of failures) {
    process.stderr.write(`\n--- TLA-ts failed (${failure.batch.join(", ")}) ---\n${failure.output}`);
  }
  console.error(`\nTLA-ts failed in ${failures.length} batch(es) (${passed}/${pending.length} models passed in ${elapsed}s).`);
  process.exit(1);
}

console.log(`TLA-ts checked ${passed} model(s) across ${workers} workers in ${elapsed}s, ${files.length - pending.length} unchanged.`);
