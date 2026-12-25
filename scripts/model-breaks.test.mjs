import { execFileSync, spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { breaksOf, idleActions, modelProblems, runModelBreaks } from "./model-breaks.mjs";

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, spawn: vi.fn(original.spawn) };
});

const home = process.cwd();
let folder;
let errors;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "model-breaks-"));
  mkdirSync(join(folder, "models"));
  symlinkSync(join(home, "node_modules"), join(folder, "node_modules"));
  process.chdir(folder);
  errors = [];
  vi.mocked(spawn).mockClear();
  vi.spyOn(console, "error").mockImplementation((text) => errors.push(text));
});
afterEach(() => {
  process.chdir(home);
  process.exitCode = undefined;
  vi.mocked(console.error).mockRestore();
  vi.mocked(spawn).mockReset();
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
    for (const change of [
      "n = x",
      "n.a[0] = x",
      "n.a[0]++",
      "--m",
      "m += 1",
      "m ??= 1",
      "m ^= 1",
      "[1].map(() => (m = x))",
    ])
      expect(namesOf(body(change)), change).toEqual(["act without `if (x) return;`"]);
    for (const change of ["other = x", "m + 1", "!m", "m === 1", "m in x", "read(m)", "const own = m"])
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
    const inside = "let n = 0;\nconst act = (x) => {\n  if (x) { // skip check: no\n    return;\n  }\n  n = 1;\n};";
    expect(namesOf(inside)).toHaveLength(1);
    expect(namesOf(body("// why: it keeps the model small."))).toHaveLength(3);
  });
});

it("reads the actions that never wrote from the coverage report", () => {
  const line = (name, counts) => `<${name} line 1, col 1 to line 1, col 4 of module ProgramCode>${counts}`;
  const report = [
    line("add", ": 2:10"),
    line("reset", ": 0:0"),
    line("same", ": 0:3"),
    line("late", ": 12:0"),
    line("rule", ""),
    `|${line("inner", ": 0:0")}`,
    line("cut", ": 0:0 more"),
  ];
  expect(idleActions(report.join("\n"))).toEqual(["reset", "late"]);
});

it("finds idle actions and unnoticed breaks with the real checker", async () => {
  const model = `let left = 1;
export const take = () => {
  if (left === 0) return;
  left = Math.max(left - 1, -1);
};
export const reset = () => {
  if (left < 9) return;
  left = 1;
};
export const neverOversold = () => left >= 0;
`;
  expect(await modelProblems(model)).toEqual([
    "reset never writes to the state",
    "no rule notices reset without `if (left < 9) return;`",
  ]);
}, 60_000);

it("runs as a script", () => {
  const run = spawnSync(process.execPath, [join(home, "scripts/model-breaks.mjs")], { encoding: "utf8" });
  expect(run.stderr).toContain("Pass --changed-since <commit> or model files.");
  expect(run.status).toBe(1);
});

/**
 * Stands in for the checker, which takes a second per run. `// red without: <code>` in a model is a rule that fails
 * once that code is gone, `// slow without: <code>` never ends then, and `// idle: <name>` is an action that never writes.
 */
function fakeChecker() {
  vi.mocked(spawn).mockImplementation((_node, [, path, ...flags]) => {
    const [code, ...notes] = readFileSync(path, "utf8").split("// rules\n");
    const textAfter = (label) =>
      Array.from(notes.join("").matchAll(RegExp(`// ${label}: (.*)`, "g")), ([, text]) => text);
    const isGone = (text) => !code.includes(text);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (flags.includes("-coverage"))
        for (const name of textAfter("idle")) {
          child.stdout.emit("data", `<${name} line 1, col 1 to line 1, col 4`);
          child.stdout.emit("data", " of module ProgramCode>: 0:0\n");
        }
      if (textAfter("slow without").some(isGone)) child.emit("close", null);
      else child.emit("close", textAfter("red without").some(isGone) ? 12 : 0);
    });
    return child;
  });
}

const GATE = `let n = 0;
export const act = (a, b, c) => {
  if (a) return;
  if (b) return;
  if (c) return;
  n = 1;
};
// rules
`;

it("runs the checker once for the model and once for each break", async () => {
  fakeChecker();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const rules = "// red without: if (b)\n// slow without: if (c)\n// idle: act\n// idle: other\n";
  expect(await modelProblems(GATE + rules)).toEqual([
    "act never writes to the state",
    "other never writes to the state",
    "no rule notices act without `if (a) return;`",
  ]);
  expect(log.mock.calls).toEqual([["Not decided after 60 seconds: act without `if (c) return;`"]]);
  log.mockRestore();
  expect(globSync(".model-breaks-*")).toEqual([]);

  const calls = vi.mocked(spawn).mock.calls.map(([, [, path, ...flags], options]) => [path, flags, options]);
  const options = { stdio: ["ignore", "pipe", "inherit"], killSignal: "SIGKILL" };
  const pathOf = (name) => expect.stringMatching(RegExp(`^\\.model-breaks-\\w+/${name}\\.tla\\.ts$`));
  expect(calls).toEqual([
    [pathOf("model"), ["-noTE", "-coverage", "60"], { ...options, timeout: undefined }],
    ...[0, 1, 2].map((index) => [pathOf(`break-${index}`), ["-noTE"], { ...options, timeout: 60_000 }]),
  ]);
});

it("counts an earlier version's writes only when an action never writes now", async () => {
  fakeChecker();
  expect(await modelProblems(GATE, GATE)).toEqual([]);
  const paths = vi.mocked(spawn).mock.calls.map(([, [, path]]) => path);
  expect(paths.filter((path) => path.endsWith("/model.tla.ts"))).toHaveLength(1);
});

it("checks the listed models with the tla package", async () => {
  fakeChecker();
  writeFileSync("models/gate.tla.ts", `${GATE}// red without: if (b)\n// red without: if (c)\n`);
  await runModelBreaks(["models/gate.tla.ts"]);
  expect(errors[0]).toBe("gate: no rule notices act without `if (a) return;`");
  const cli = realpathSync(join(home, "node_modules/tla/dist/cli.js"));
  for (const [node, [script]] of vi.mocked(spawn).mock.calls) expect([node, script]).toEqual([process.execPath, cli]);
});

it("stops at a model that already fails", async () => {
  fakeChecker();
  expect(await modelProblems(`${GATE}// red without: gone\n// idle: act\n`)).toEqual([
    "the checker fails before anything is broken:\n<act line 1, col 1 to line 1, col 4 of module ProgramCode>: 0:0\n",
  ]);
});

it("fails a branch only for what it adds to its changed models", async () => {
  fakeChecker();
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: folder });
  const commit = (files) => {
    for (const [name, source] of Object.entries(files)) writeFileSync(join("models", name), source);
    git("add", "-A", "models");
    git("commit", "-qm", "change");
  };
  const covered = "// red without: if (b)\n// red without: if (c)\n";
  git("init", "-qb", "main");
  const old = `${GATE}${covered}// idle: act\n`;
  commit({ "old.tla.ts": old, "kept.tla.ts": GATE, "moved.tla.ts": GATE, "notes.ts": "1" });
  git("checkout", "-qb", "work");
  git("checkout", "-q", "main");
  commit({ "old.tla.ts": GATE, "later.tla.ts": GATE });
  git("checkout", "-q", "work");

  commit({ "old.tla.ts": `// A gate.\n${old}`, "notes.ts": "2" });
  await runModelBreaks(["--changed-since", "main"]);
  expect([errors, process.exitCode]).toEqual([[], undefined]);

  git("mv", "models/moved.tla.ts", "models/new.tla.ts");
  commit({ "old.tla.ts": `${GATE}// red without: if (c)\n// idle: act\n// idle: other\n` });
  await runModelBreaks(["--changed-since", "main"]);
  expect(errors).toEqual([
    "new: no rule notices act without `if (a) return;`",
    "new: no rule notices act without `if (b) return;`",
    "new: no rule notices act without `if (c) return;`",
    "old: other never writes to the state",
    "old: no rule notices act without `if (b) return;`",
    "\nFix an action that never writes. Add a rule for each break, or put `// skip check: <why>` above a harmless one.",
  ]);
  expect(process.exitCode).toBe(1);
});

it("asks for models or a commit", async () => {
  await expect(runModelBreaks([])).rejects.toThrow("Pass --changed-since <commit> or model files.");
});
