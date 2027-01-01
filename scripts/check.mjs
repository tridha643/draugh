#!/usr/bin/env node
/**
 * Runs independent verification checks in parallel and prints buffered output on failure.
 *
 * Modes:
 *   all    — root static checks + TLA + backend tests in parallel (used by `pnpm check`)
 *   static — root + web static checks in parallel without tests or build (used by `pnpm check:static`)
 *   web    — web typecheck, imports, complexity, and build in parallel (used by `pnpm web:check`)
 */
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

const ROOT_STATIC = [
  { name: "typecheck", cmd: ["pnpm", "typecheck"] },
  { name: "lint", cmd: ["pnpm", "lint"] },
  { name: "fmt:check", cmd: ["pnpm", "fmt:check"] },
  { name: "fallow", cmd: ["pnpm", "exec", "fallow"] },
  { name: "fallow architecture", cmd: ["pnpm", "exec", "fallow", "architecture"] },
  { name: "fta", cmd: ["pnpm", "fta"] },
  { name: "tla", cmd: ["pnpm", "tla"] },
  { name: "git diff", cmd: ["git", "diff", "HEAD", "--check"] },
];

const WEB_STATIC = [
  { name: "web:typecheck", cmd: ["pnpm", "--dir", "web", "typecheck"] },
  { name: "web:imports", cmd: ["pnpm", "--dir", "web", "imports"] },
  { name: "web:complexity", cmd: ["pnpm", "--dir", "web", "complexity"] },
];

export const SUITES = {
  static: [...ROOT_STATIC, ...WEB_STATIC],
  web: [...WEB_STATIC, { name: "web:build", cmd: ["pnpm", "--dir", "web", "build"] }],
  all: [...ROOT_STATIC, { name: "test", cmd: ["pnpm", "test"] }],
};

export function runTask(task) {
  const started = performance.now();
  return new Promise((resolve) => {
    const [file, ...args] = task.cmd;
    const chunks = [];
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => {
      resolve({
        name: task.name,
        code: 1,
        ms: Math.round(performance.now() - started),
        output: String(error),
      });
    });
    child.on("close", (code) => {
      resolve({
        name: task.name,
        code: code ?? 1,
        ms: Math.round(performance.now() - started),
        output: Buffer.concat(chunks).toString("utf8"),
      });
    });
  });
}

export async function runSuite(tasks, runner = runTask) {
  const started = performance.now();
  const results = await Promise.all(tasks.map((task) => runner(task)));
  const totalMs = Math.round(performance.now() - started);
  const failed = results.filter((result) => result.code !== 0);
  return { ok: failed.length === 0, totalMs, results, failed };
}

export function formatSummary(report) {
  const lines = report.results.map(
    (result) => `${result.code === 0 ? "PASS" : "FAIL"} ${result.name.padEnd(20)} ${(result.ms / 1000).toFixed(2)}s`,
  );
  lines.push(
    report.ok
      ? `All ${report.results.length} checks passed in ${(report.totalMs / 1000).toFixed(2)}s.`
      : `${report.failed.length} of ${report.results.length} checks failed in ${(report.totalMs / 1000).toFixed(2)}s.`,
  );
  return lines.join("\n");
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "all";
  const tasks = SUITES[mode];
  if (!tasks) {
    console.error(`Unknown check mode "${mode}". Expected one of: ${Object.keys(SUITES).join(", ")}`);
    process.exit(2);
  }
  const report = await runSuite(tasks);
  for (const failure of report.failed) {
    process.stderr.write(`\n--- ${failure.name} failed (exit ${failure.code}) ---\n${failure.output}`);
  }
  console.log(formatSummary(report));
  process.exit(report.ok ? 0 : 1);
}
