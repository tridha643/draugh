import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { startKyber } from "../scripts/kyber.mjs";
import boards from "./cases/boards.mjs";
import canvas from "./cases/canvas.mjs";
import layout from "./cases/layout.mjs";
import overflow from "./cases/overflow.mjs";
import repoWork from "./cases/repo.mjs";
import review from "./cases/review.mjs";
import textHeavy from "./cases/text-heavy.mjs";
import { runClaude } from "./claude.mjs";
import { startDraugh } from "./draugh.mjs";

const HERE = import.meta.dirname;
const { values: flags } = parseArgs({
  options: {
    case: { type: "string" },
    trials: { type: "string", default: "3" },
    jobs: { type: "string", default: "4" },
    model: { type: "string", default: "claude-opus-5-6" },
    effort: { type: "string", default: "medium" },
    ref: { type: "string" },
    out: { type: "string", default: join(HERE, "results", new Date().toISOString().replaceAll(":", "-")) },
  },
});

const git = (...args) => execFileSync("git", args, { cwd: HERE, encoding: "utf8" }).trim();
const work = mkdtempSync(join(tmpdir(), "draugh-evals-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

/** The code and prompts under test: this checkout, or `--ref` in a temporary worktree with the same packages. */
const checkout = () => {
  const root = resolve(HERE, "..");
  if (flags.ref === undefined) return root;
  const tree = join(work, "ref");
  git("worktree", "add", "-q", "--detach", tree, flags.ref);
  process.prependListener("exit", () => git("worktree", "remove", "--force", tree));
  for (const path of ["node_modules", "web/node_modules", "web/dist"]) symlinkSync(join(root, path), join(tree, path));
  return tree;
};

const CASES = [...boards, ...canvas, ...layout, ...overflow, ...repoWork, ...review, ...textHeavy];
const wanted = flags.case?.split(",");
const selected = CASES.filter(({ id }) => !wanted || wanted.some((prefix) => id.startsWith(prefix)));

/** Sends the prompts one after another in one session. */
async function converse(testCase, world) {
  const prompts = [testCase.setup ? await testCase.setup(world) : testCase.prompt].flat();
  const turns = [];
  for (const prompt of prompts) {
    turns.push(
      await runClaude({
        tools: ["Read", "Write", "Edit", "Glob", "Grep", "Skill", "ToolSearch"],
        timeoutMs: 480_000,
        ...testCase,
        ...world,
        prompt,
        model: flags.model,
        effort: flags.effort,
        resume: turns.at(-1)?.session,
      }),
    );
  }
  const sum = (key) => turns.reduce((total, turn) => total + turn[key], 0);
  return {
    ...turns.at(-1),
    turns,
    calls: turns.flatMap((turn) => turn.calls),
    costUsd: sum("costUsd"),
    ms: sum("ms"),
    isTimeout: turns.some((turn) => turn.isTimeout),
  };
}

const save = (name, contents) => {
  mkdirSync(flags.out, { recursive: true });
  writeFileSync(join(flags.out, name), contents);
};

const passed = (run, checks) => !run.isTimeout && Object.values(checks).every((check) => check.ok);

async function trial(testCase, n, { repo, databaseUrl, browser }) {
  const dir = mkdtempSync(join(work, `${testCase.id}-`));
  const cwd = join(dir, "project");
  mkdirSync(cwd);
  const draugh = testCase.repo ? undefined : await startDraugh({ repo, databaseUrl, browser, dir });
  try {
    const world = { draugh, cwd, dir, repo, databaseUrl };
    const run = await converse(testCase, world);
    await draugh?.shoot(join(flags.out, `${testCase.id}.${n}`));
    const checks = await testCase.check({ ...world, run });
    const isPass = passed(run, checks);
    const { turns, transcript: _, ...summary } = run;
    save(`${testCase.id}.${n}.jsonl`, turns.map((turn) => turn.transcript).join("\n"));
    return { id: testCase.id, n, isPass, checks, ...summary };
  } finally {
    await draugh?.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

const broke = (id, n, error) => ({
  id,
  n,
  ms: 0,
  isPass: false,
  isBroken: true,
  checks: { ran: { ok: false, saw: String(error).slice(0, 300) } },
});

const announce = ({ id, n, ms, isPass, checks }) => {
  const seen = Object.entries(checks).map(([name, { ok, saw }]) => `${name}: ${ok ? "ok" : "FAIL"} (${saw})`);
  console.log(`${isPass ? "PASS" : "FAIL"} ${id} #${n} ${Math.round(ms / 1000)}s ${seen.join(" · ")}`);
};

/** Runs every trial, `--jobs` at a time, on one throwaway Kyber and one browser. */
async function runAll() {
  const repo = checkout();
  const db = await startKyber(true);
  process.prependListener("exit", db.stop);
  const browser = await chromium.launch();
  const queue = Array.from({ length: Number(flags.trials) }, (_, n) => selected.map((c) => [c, n + 1])).flat();
  const results = [];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [testCase, n] = next;
      results.push(
        await trial(testCase, n, { repo, databaseUrl: db.url, browser }).catch((e) => broke(testCase.id, n, e)),
      );
      announce(results.at(-1));
    }
  };
  await Promise.all(Array.from({ length: Number(flags.jobs) }, worker));
  await browser.close();
  return results;
}

const score = (split, results) => {
  const rows = selected.filter((c) => c.split === split).map(({ id }) => results.filter((r) => r.id === id));
  const line = (runs) => `${runs.filter((r) => r.isPass).length}/${runs.length}`;
  return rows.length
    ? [`\n${split}: ${line(rows.flat())}`, ...rows.map((runs) => `  ${line(runs)}  ${runs[0].id}`)]
    : [];
};

const results = await runAll();
const about = { ref: flags.ref ?? "working tree", model: flags.model, effort: flags.effort };
save("results.json", JSON.stringify({ about, results }, null, 2));
console.log(
  [`\n${Object.values(about).join(", ")}`, ...["tune", "held", "guard"].flatMap((s) => score(s, results))].join("\n"),
);
const broken = results.filter((r) => r.isBroken).length;
if (broken) console.log(`\n${broken} runs broke before Claude finished. They count as failures.`);
console.log(`\nTranscripts and scores: ${flags.out}`);
process.exit();
