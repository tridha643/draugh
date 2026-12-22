#!/usr/bin/env node
// Prints a JSON timing table for the check pipeline and two hot paths.
// Usage: node scripts/bench.mjs [step ...]   (no args runs every step)
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { Effect } from "effect";
import { startKyber } from "./kyber.mjs";
import { connectDatabase } from "../src/adapters/kyber/database.ts";
import { makeBoardStore } from "../src/adapters/kyber/store.ts";
import { renderSandboxDocument } from "../src/adapters/http/sandbox-document.ts";

const COMMANDS = {
  typecheck: ["pnpm", "typecheck"],
  lint: ["pnpm", "lint"],
  fmt: ["pnpm", "fmt:check"],
  fallow: ["pnpm", "exec", "fallow"],
  "fallow architecture": ["pnpm", "exec", "fallow", "architecture"],
  vitest: ["pnpm", "test"],
  "web:check": ["pnpm", "web:check"],
  "web test": ["pnpm", "--dir", "web", "test"],
};
const OPS = 20;

const round = (ms) => Math.round(ms * 100) / 100;
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const timeCommand = ([file, ...args]) => {
  const start = performance.now();
  const result = spawnSync(file, args, { stdio: "ignore" });
  return { ms: round(performance.now() - start), ok: result.status === 0 };
};

const timeAsync = async (fn) => {
  const start = performance.now();
  await fn();
  return performance.now() - start;
};

const withTempDir = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), "draugh-bench-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const author = "bench@local";
const cardInput = (i) => ({
  id: `card-${i % 4}`,
  kind: "html",
  title: `Card ${i}`,
  content: `<main>${i}</main>`,
  baseVersion: null,
  frame: undefined,
  edges: undefined,
  message: `write ${i}`,
  author,
  idempotencyKey: `k${i}`,
});

const openStore = (sql, dir) => Effect.runPromise(makeBoardStore(sql, dir));

const benchOpens = async (sql, root) => {
  const opens = [];
  for (let i = 0; i < OPS; i += 1) opens.push(await timeAsync(() => openStore(sql, join(root, `fresh-${i}`))));
  return median(opens);
};

const nextInput = async (store, i) => {
  const current = await Effect.runPromise(store.getCard(`card-${i % 4}`));
  return { ...cardInput(i), baseVersion: current?.baseVersion ?? null };
};

const benchCommits = async (sql, dir) => {
  const store = await openStore(sql, dir);
  const commits = [];
  for (let i = 0; i < OPS; i += 1) {
    const input = await nextInput(store, i);
    commits.push(await timeAsync(() => Effect.runPromise(store.commitCard(input))));
  }
  return median(commits);
};

const benchBoardStore = (sql) =>
  withTempDir(async (root) => {
    const open = await benchOpens(sql, root);
    const commit = await benchCommits(sql, join(root, "hot"));
    const reopen = await timeAsync(() => openStore(sql, join(root, "hot")));
    return {
      "open fresh (ms/op)": round(open),
      "reopen existing (ms)": round(reopen),
      "commit (ms/op)": round(commit),
    };
  });

const MARKDOWN = "# Heading\n\nSome **bold** text.\n\n```ts\nconst answer: number = 42;\n```\n";

const benchSandbox = async () => {
  const results = {};
  for (const [kind, content] of [
    ["html", "<main><h1>hi</h1></main>"],
    ["md", MARKDOWN],
  ]) {
    const card = { id: `bench-${kind}`, kind, content };
    const render = () => renderSandboxDocument(card, "night", "http://127.0.0.1:4242");
    const cold = await timeAsync(render);
    const warm = [];
    for (let i = 0; i < OPS; i += 1) warm.push(await timeAsync(render));
    results[`${kind} cold (ms)`] = round(cold);
    results[`${kind} warm (ms/op)`] = round(median(warm));
  }
  return results;
};

const selected = new Set(process.argv.slice(2));
const wants = (name) => selected.size === 0 || selected.has(name);

const report = { commands: {}, boardStore: undefined, renderSandboxDocument: undefined };
for (const [name, command] of Object.entries(COMMANDS)) {
  if (wants(name)) report.commands[name] = timeCommand(command);
}
if (wants("kyber")) {
  // Temporary directories isolate board keys, but their rows outlive the directories.
  const db = await startKyber(true);
  let sql;
  try {
    sql = await connectDatabase(db.url);
    report.boardStore = await benchBoardStore(sql);
  } finally {
    try {
      await sql?.end();
    } finally {
      db.stop();
    }
  }
}
if (wants("sandbox")) report.renderSandboxDocument = await benchSandbox();
console.log(JSON.stringify(report, null, 2));
