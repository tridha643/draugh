import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { formatSummary, runCheck, runSuite, SUITES } from "./check.mjs";

test("SUITES defines exact commands for static, web, and all modes", () => {
  const rootStatic = [
    { name: "typecheck", cmd: ["pnpm", "typecheck"] },
    { name: "lint", cmd: ["pnpm", "lint"] },
    { name: "fmt:check", cmd: ["pnpm", "fmt:check"] },
    { name: "fallow", cmd: ["pnpm", "exec", "fallow"] },
    { name: "fallow architecture", cmd: ["pnpm", "exec", "fallow", "architecture"] },
    { name: "fta", cmd: ["pnpm", "fta"] },
    { name: "tla", cmd: ["pnpm", "tla"] },
    { name: "git diff", cmd: ["git", "diff", "HEAD", "--check"] },
  ];
  const webStatic = [
    { name: "web:typecheck", cmd: ["pnpm", "--dir", "web", "typecheck"] },
    { name: "web:imports", cmd: ["pnpm", "--dir", "web", "imports"] },
    { name: "web:complexity", cmd: ["pnpm", "--dir", "web", "complexity"] },
  ];
  expect(SUITES.static).toEqual([...rootStatic, ...webStatic]);
  expect(SUITES.web).toEqual([...webStatic, { name: "web:build", cmd: ["pnpm", "--dir", "web", "build"] }]);
  expect(SUITES.all).toEqual([...rootStatic, { name: "test", cmd: ["pnpm", "test"] }]);
});

test("runSuite executes tasks concurrently and formats both passing and failing summaries", async () => {
  const started = [];
  const ticks = [1000, 1120];
  const passing = await runSuite(
    [{ name: "ok-task", cmd: ["true"] }],
    async (task) => {
      started.push(task.name);
      return { name: task.name, code: 0, ms: 120, output: "" };
    },
    () => ticks.shift(),
  );
  expect(started).toEqual(["ok-task"]);
  expect(passing.ok).toBe(true);
  expect(passing.failed).toEqual([]);
  expect(passing.totalMs).toBe(120);
  expect(formatSummary(passing)).toBe(
    ["PASS ok-task              0.12s", "All 1 checks passed in 0.12s."].join("\n"),
  );

  const failTicks = [500, 870];
  const failing = await runSuite(
    [
      { name: "ok-task", cmd: ["true"] },
      { name: "bad-task", cmd: ["false"] },
    ],
    async (task) =>
      task.name === "ok-task"
        ? { name: task.name, code: 0, ms: 120, output: "" }
        : { name: task.name, code: 1, ms: 250, output: "boom\n" },
    () => failTicks.shift(),
  );
  expect(failing.ok).toBe(false);
  expect(failing.totalMs).toBe(370);
  expect(failing.failed).toEqual([{ name: "bad-task", code: 1, ms: 250, output: "boom\n" }]);
  expect(formatSummary(failing)).toBe(
    [
      "PASS ok-task              0.12s",
      "FAIL bad-task             0.25s",
      "1 of 2 checks failed in 0.37s.",
    ].join("\n"),
  );
});

test("runCheck handles default mode, passing runs, failing runs, and unknown modes", async () => {
  const suites = { all: [{ name: "a", cmd: ["true"] }], web: [{ name: "w", cmd: ["false"] }] };
  const out = [];
  const err = [];
  const passTicks = [100, 200];
  const okCode = await runCheck([], {
    suites,
    runner: async (task) => ({ name: task.name, code: 0, ms: 100, output: "" }),
    now: () => passTicks.shift(),
    writeOut: (text) => out.push(text),
    writeErr: (text) => err.push(text),
  });
  expect(okCode).toBe(0);
  expect(err).toEqual([]);
  expect(out.join("")).toBe("PASS a                    0.10s\nAll 1 checks passed in 0.10s.\n");

  out.length = 0;
  const failTicks = [100, 350];
  const failCode = await runCheck(["web"], {
    suites,
    runner: async (task) => ({ name: task.name, code: 1, ms: 250, output: "oops\n" }),
    now: () => failTicks.shift(),
    writeOut: (text) => out.push(text),
    writeErr: (text) => err.push(text),
  });
  expect(failCode).toBe(1);
  expect(err.join("")).toBe("\n--- w failed (exit 1) ---\noops\n");
  expect(out.join("")).toBe("FAIL w                    0.25s\n1 of 1 checks failed in 0.25s.\n");

  err.length = 0;
  const badCode = await runCheck(["bogus"], {
    suites,
    writeOut: (text) => out.push(text),
    writeErr: (text) => err.push(text),
  });
  expect(badCode).toBe(2);
  expect(err.join("")).toBe('Unknown check mode "bogus". Expected one of: all, web\n');
});

test("CLI rejects unknown check modes with exit code 2", () => {
  const run = spawnSync(process.execPath, ["scripts/check.mjs", "unknown-mode"], { encoding: "utf8" });
  expect(run.status).toBe(2);
  expect(run.stderr).toContain('Unknown check mode "unknown-mode"');
});
