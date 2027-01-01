import { expect, test } from "vitest";
import { formatSummary, runSuite, SUITES } from "./check.mjs";

test("SUITES covers static, web, and all modes with the expected gates", () => {
  expect(SUITES.all.map((task) => task.name)).toEqual([
    "typecheck",
    "lint",
    "fmt:check",
    "fallow",
    "fallow architecture",
    "fta",
    "tla",
    "git diff",
    "test",
  ]);
  expect(SUITES.web.map((task) => task.name)).toEqual(["web:typecheck", "web:imports", "web:complexity", "web:build"]);
  expect(SUITES.static.map((task) => task.name)).toContain("web:typecheck");
  expect(SUITES.static.map((task) => task.name)).not.toContain("test");
});

test("runSuite executes tasks concurrently and reports failures cleanly", async () => {
  const started = [];
  const report = await runSuite(
    [
      { name: "ok-task", cmd: ["true"] },
      { name: "bad-task", cmd: ["false"] },
    ],
    async (task) => {
      started.push(task.name);
      return task.name === "ok-task"
        ? { name: task.name, code: 0, ms: 120, output: "" }
        : { name: task.name, code: 1, ms: 250, output: "boom\n" };
    },
  );
  expect(started).toEqual(["ok-task", "bad-task"]);
  expect(report.ok).toBe(false);
  expect(report.failed).toEqual([{ name: "bad-task", code: 1, ms: 250, output: "boom\n" }]);
  const summary = formatSummary(report);
  expect(summary).toContain("PASS ok-task");
  expect(summary).toContain("FAIL bad-task");
  expect(summary).toContain("1 of 2 checks failed");
});
