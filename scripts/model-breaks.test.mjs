import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { breaksOf, idleActions, modelProblems, runModelBreaks } from "./model-breaks.mjs";

const TICKETS = `let left = 2;
let open = true;
export const take = () => {
  if (!open) return;
  if (left === 0) return;
  left = Math.max(left - 1, -1);
};
export const close = () => {
  open = false;
};
`;
const RULE = "export const neverOversold = () => left >= 0;\n";
const IDLE = "export const reset = () => {\n  if (left < 9) return;\n  left = 2;\n};\n";

const home = process.cwd();
let folder;
let errors;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "model-breaks-"));
  mkdirSync(join(folder, "models"));
  symlinkSync(join(home, "node_modules"), join(folder, "node_modules"));
  process.chdir(folder);
  errors = [];
  vi.spyOn(console, "error").mockImplementation((text) => errors.push(text));
});
afterEach(() => {
  process.chdir(home);
  process.exitCode = undefined;
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true });
});

describe("breaksOf", () => {
  const namesOf = (source) => breaksOf(source).map(({ name }) => name);

  it("leaves out each early exit and each side of a condition", () => {
    const source = "let n = 0;\nexport const up = (by) => {\n  if (n > 1 ||\n    by) { return; }\n  n = by && 1;\n};\n";
    const start = "let n = 0;\nexport const up = (by) => {\n  ";
    expect(breaksOf(source)).toEqual([
      { name: "up without `if (n > 1 || by) { return; }`", source: `${start};\n  n = by && 1;\n};\n` },
      {
        name: "up without `n > 1` in `n > 1 || by`",
        source: `${start}if ((by)) { return; }\n  n = by && 1;\n};\n`,
      },
      {
        name: "up without `by` in `n > 1 || by`",
        source: `${start}if ((n > 1)) { return; }\n  n = by && 1;\n};\n`,
      },
      {
        name: "up without `by` in `by && 1`",
        source: `${start}if (n > 1 ||\n    by) { return; }\n  n = (1);\n};\n`,
      },
      {
        name: "up without `1` in `by && 1`",
        source: `${start}if (n > 1 ||\n    by) { return; }\n  n = (by);\n};\n`,
      },
    ]);
  });

  it("only breaks code that changes the state", () => {
    const state = "let n = { a: [0] }; let m = 0; const other = 0;";
    const body = (change) => `${state}\nfunction act(x) { if (x) return; ${change} }`;
    for (const change of ["n = x", "n.a[0] = x", "n.a[0]++", "--m", "m += 1", "m ??= 1", "[1].map(() => (m = x))"])
      expect(namesOf(body(change)), change).toEqual(["act without `if (x) return;`"]);
    for (const change of ["other = x", "m + 1", "!m", "m === 1", "read(m)", "const own = m"])
      expect(namesOf(body(change)), change).toEqual([]);
  });

  it("keeps an if that does more than stop", () => {
    const body = (statement) => `let n = 0;\nconst act = (x) => { ${statement} n = 1; };`;
    for (const statement of [
      "if (x) return 1;",
      "if (x) return; else n = 2;",
      "if (x) { n = 2; return; }",
      "if (x) {}",
      "if (x) n = 2;",
      "return;",
    ])
      expect(namesOf(body(statement)), statement).toEqual([]);
  });

  it("skips a statement whose comment says why", () => {
    const body = (comment) => `let n = 0;\nconst act = (x, y) => {\n  ${comment}\n  if (x && y) return;\n  n = 1;\n};`;
    expect(namesOf(body("// skip check: it only keeps the model small."))).toEqual([]);
    expect(namesOf(body("// skip check: "))).toHaveLength(3);
    expect(namesOf(body("// why: it keeps the model small."))).toHaveLength(3);
  });
});

it("reads the actions that never wrote from the coverage report", () => {
  const line = (name, counts) => `<${name} line 1, col 1 to line 1, col 4 of module ProgramCode>${counts}`;
  const report = [line("add", ": 2:10"), line("reset", ": 0:0"), line("same", ": 0:3"), line("rule", ""), "  x: 0:0"];
  expect(idleActions(report.join("\n"))).toEqual(["reset"]);
});

it("finds idle actions and breaks no rule notices, and cleans up", async () => {
  expect(await modelProblems(TICKETS + IDLE + RULE)).toEqual([
    "reset never writes to the state",
    "no rule notices take without `if (!open) return;`",
    "no rule notices reset without `if (left < 9) return;`",
  ]);
  expect(globSync(".model-breaks-*")).toEqual([]);
}, 30_000);

it("stops at a model that already fails", async () => {
  const [problem, ...more] = await modelProblems(
    "let n = 0;\nexport const up = () => {\n  n = 1;\n};\nexport const zero = () => n === 0;\n",
  );
  expect(problem).toMatch(/^the checker fails before anything is broken:\n[^]*Invariant zero is violated/);
  expect(more).toEqual([]);
}, 30_000);

it("fails a branch only for what it adds to its changed models", async () => {
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: folder });
  const commit = (files) => {
    for (const [name, source] of Object.entries(files)) writeFileSync(join("models", name), source);
    git("add", "models");
    git("commit", "-qm", "change");
  };
  git("init", "-qb", "main");
  commit({ "old.tla.ts": TICKETS + IDLE + RULE, "kept.tla.ts": TICKETS + IDLE, "notes.ts": "1" });
  git("checkout", "-qb", "work");
  commit({ "old.tla.ts": `// Sells tickets.\n${TICKETS}${IDLE}${RULE}`, "notes.ts": "2" });
  await runModelBreaks(["--changed-since", "main"]);
  expect([errors, process.exitCode]).toEqual([[], undefined]);

  commit({ "old.tla.ts": TICKETS + IDLE.replaceAll("reset", "restock"), "new.tla.ts": TICKETS + RULE });
  await runModelBreaks(["--changed-since", "main"]);
  expect(errors).toEqual([
    "new: no rule notices take without `if (!open) return;`",
    "old: restock never writes to the state",
    "old: no rule notices take without `if (left === 0) return;`",
    "old: no rule notices restock without `if (left < 9) return;`",
    expect.stringContaining("// skip check: <why>"),
  ]);
  expect(process.exitCode).toBe(1);
}, 60_000);
