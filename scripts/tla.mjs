#!/usr/bin/env node
/**
 * Runs TLA+ models in parallel across worker slots while batching small models
 * to amortize `tla-ts` startup cost. Equivalent to `tla 'models/*.tla.ts' -noTE`.
 */
import { spawn } from "node:child_process";
import { globSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { buildBatches } from "./tla-lib.mjs";

const require = createRequire(import.meta.url);
const tlaCli = join(dirname(require.resolve("tla/package.json")), "dist", "cli.js");

function runBatch(batch, flags) {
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

const args = process.argv.slice(2);
const extraFlags = args.filter((arg) => arg.startsWith("-"));
const explicitFiles = args.filter((arg) => !arg.startsWith("-"));
const files =
  explicitFiles.length > 0
    ? explicitFiles
    : globSync("models/*.tla.ts").sort((a, b) => statSync(b).size - statSync(a).size);

if (files.length === 0) {
  console.error("No TLA+ models found.");
  process.exit(1);
}

const requested = Number(process.env.TLA_WORKERS);
const workers = Math.max(
  1,
  Math.min(files.length, requested > 0 ? Math.floor(requested) : Math.min(availableParallelism(), 8)),
);
const flags = extraFlags.length > 0 ? extraFlags : ["-noTE"];
const batches = buildBatches(files, workers);

let next = 0;
let passed = 0;
const failures = [];
const started = performance.now();

const worker = async () => {
  while (next < batches.length) {
    const batch = batches[next++];
    const result = await runBatch(batch, flags);
    if (result.code === 0) passed += batch.length;
    else failures.push(result);
  }
};

await Promise.all(Array.from({ length: workers }, worker));
const elapsed = ((performance.now() - started) / 1000).toFixed(2);

if (failures.length > 0) {
  for (const failure of failures) {
    process.stderr.write(`\n--- TLA+ failed (${failure.batch.join(", ")}) ---\n${failure.output}`);
  }
  console.error(`\nTLA+ failed in ${failures.length} batch(es) (${passed}/${files.length} models passed in ${elapsed}s).`);
  process.exit(1);
}

console.log(`TLA+ checked ${passed} model(s) across ${workers} workers in ${elapsed}s.`);
