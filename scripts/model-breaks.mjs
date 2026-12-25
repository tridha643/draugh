#!/usr/bin/env node
/**
 * Fails when an action in a model never writes to the state, or when no rule notices that the model was broken on
 * purpose.
 *
 * Each break leaves out one early exit or one side of a condition in code that changes the state. What was
 * already wrong at `--changed-since` doesn't fail. When a break is harmless, put `// skip check: <why>` above its
 * statement.
 *
 * Usage: node scripts/model-breaks.mjs --changed-since <commit>, or list model files to see every unnoticed break.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";

const tla = createRequire(import.meta.url).resolve("tla/package.json");
const CLI = join(dirname(tla), "dist", "cli.js");
// The repo's TypeScript 7 has no parser API for scripts, so this borrows the TypeScript 6 the checker ships with.
const ts = createRequire(tla)("@typescript/typescript6");

/** Leaving out a limit can let a model grow forever, so its check is stopped. */
const BREAK_SECONDS = 60;

const { SyntaxKind } = ts;
const UPDATES = [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken];
const JOINS = [SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken];

const isStop = (node) =>
  (ts.isReturnStatement(node) && !node.expression) ||
  (ts.isBlock(node) && node.statements.length === 1 && isStop(node.statements[0]));

const isEarlyExit = (node) => ts.isIfStatement(node) && !node.elseStatement && isStop(node.thenStatement);

/** Returns the variable that an assignment or update writes to, looking through `a.b[c]`. */
function writtenName(node) {
  const operator = node.operatorToken?.kind;
  let target = UPDATES.includes(node.operator) ? node.operand : null;
  if (operator >= SyntaxKind.FirstAssignment && operator <= SyntaxKind.LastAssignment) target = node.left;
  while (target?.expression) target = target.expression;
  return target?.text;
}

const oneLine = (node) => node.getText().replace(/\s+/g, " ");
const leadingText = (node) => node.getFullText().slice(0, -node.getText().length);
const isSkipped = (node) => ts.isStatement(node) && /\/\/ skip check: \S/.test(leadingText(node));

/** Lists each piece that can be left out of a node, with the code that takes its place. */
function omissions(node) {
  if (isEarlyExit(node)) return [[";", `without \`${oneLine(node)}\``]];
  if (!JOINS.includes(node.operatorToken?.kind)) return [];
  return [
    [node.left, node.right],
    [node.right, node.left],
  ].map(([gone, kept]) => [`(${kept.getText()})`, `without \`${oneLine(gone)}\` in \`${oneLine(node)}\``]);
}

/** Lists the breaks of a model as `{ name, source }`. */
export function breaksOf(source) {
  const file = ts.createSourceFile("", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declarations = file.statements.flatMap((statement) => statement.declarationList?.declarations ?? [statement]);
  const state = new Set(
    declarations.filter((node) => node.parent.flags & ts.NodeFlags.Let).map(({ name }) => name.text),
  );
  const changesState = (node) => state.has(writtenName(node)) || ts.forEachChild(node, changesState);

  const breaks = [];
  const visit = (node, action) => {
    if (isSkipped(node)) return;
    for (const [text, what] of omissions(node)) {
      const broken = source.slice(0, node.getStart()) + text + source.slice(node.getEnd());
      breaks.push({ name: `${action} ${what}`, source: broken });
    }
    ts.forEachChild(node, (child) => visit(child, action));
  };
  for (const node of declarations) if (changesState(node)) visit(node, node.name.text);
  return breaks;
}

/** Lists the actions that never wrote to the state, from the checker's `-coverage` report. */
export const idleActions = (output) =>
  Array.from(output.matchAll(/^<(\w+) line .* of module ProgramCode>: \d+:0$/gm), ([, name]) => name);

/** Runs the checker on some code. A model that takes too long has no exit code. */
function check(path, source, flags, timeout) {
  writeFileSync(path, source);
  return new Promise((resolve) => {
    let output = "";
    const options = { stdio: ["ignore", "pipe", "inherit"], timeout, killSignal: "SIGKILL" };
    const child = spawn(process.execPath, [CLI, path, "-noTE", ...flags], options);
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code, output }));
  });
}

/** Returns the breaks that the checker passes, so no rule notices them. */
async function unnoticed(breaks, folder) {
  const queue = [...breaks.entries()];
  const passed = [];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, { name, source }] = next;
      const { code } = await check(join(folder, `break-${index}.tla.ts`), source, [], BREAK_SECONDS * 1000);
      if (code === 0) passed.push(index);
      if (code === null) console.log(`Not decided after ${BREAK_SECONDS} seconds: ${name}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), 6) }, worker));
  return breaks.filter((_, index) => passed.includes(index));
}

/** Lists what is wrong with a model, leaving out what was already wrong in its `earlier` version. */
export async function modelProblems(source, earlier = "") {
  // A model imports app code from one folder below the repo's root.
  const folder = mkdtempSync(".model-breaks-");
  const count = (code) => check(join(folder, "model.tla.ts"), code, ["-coverage", "60"]);
  try {
    const [{ code, output }, missed] = await Promise.all([count(source), unnoticed(breaksOf(source), folder)]);
    if (code !== 0) return [`the checker fails before anything is broken:\n${output}`];
    const idle = new Set(idleActions(output));
    const names = new Set(missed.map(({ name }) => name));
    if (earlier) {
      const before = breaksOf(earlier).filter(({ name }) => names.has(name));
      for (const { name } of await unnoticed(before, folder)) names.delete(name);
      if (idle.size) for (const name of idleActions((await count(earlier)).output)) idle.delete(name);
    }
    return [
      ...Array.from(idle, (name) => `${name} never writes to the state`),
      ...Array.from(names, (name) => `no rule notices ${name}`),
    ];
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

function changedModels(base) {
  const fork = git("merge-base", base, "HEAD").trim();
  const changed = (filter) =>
    git("diff", "--name-only", "--no-renames", `--diff-filter=${filter}`, fork, "HEAD", "--", "models/*.tla.ts")
      .split("\n")
      .filter(Boolean);
  return [
    ...changed("A").map((file) => ({ file })),
    ...changed("M").map((file) => ({ file, earlier: git("show", `${fork}:${file}`) })),
  ];
}

export async function runModelBreaks(args) {
  const { values, positionals } = parseArgs({
    args,
    options: { "changed-since": { type: "string" } },
    allowPositionals: true,
  });
  const base = values["changed-since"];
  if (!base && !positionals.length) throw Error("Pass --changed-since <commit> or model files.");
  for (const { file, earlier } of base ? changedModels(base) : positionals.map((file) => ({ file }))) {
    const problems = await modelProblems(readFileSync(file, "utf8"), earlier);
    for (const problem of problems) console.error(`${basename(file, ".tla.ts")}: ${problem}`);
    if (problems.length) process.exitCode = 1;
  }
  if (process.exitCode) {
    console.error(
      "\nFix an action that never writes. Add a rule for each break, or put `// skip check: <why>` above a harmless one.",
    );
  }
}

if (import.meta.main) await runModelBreaks(process.argv.slice(2));
