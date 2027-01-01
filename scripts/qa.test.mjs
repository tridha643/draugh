import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { buildQaReport, classifyResponseError, formatQaReport, isTrackedOrigin, parseQaArgs } from "./qa.mjs";

test("parseQaArgs parses default, flag, and equals-style options", () => {
  expect(parseQaArgs([])).toEqual({ screenshotsDir: null, json: false, headed: false });
  expect(parseQaArgs(["--json", "--headed", "--screenshots", "/tmp/qa-shots"])).toEqual({
    screenshotsDir: "/tmp/qa-shots",
    json: true,
    headed: true,
  });
  expect(parseQaArgs(["--screenshots=/tmp/shots"])).toEqual({
    screenshotsDir: "/tmp/shots",
    json: false,
    headed: false,
  });
});

test("parseQaArgs rejects unknown flags, positionals, and missing screenshot paths", () => {
  expect(() => parseQaArgs(["--unknown"])).toThrow(/Unknown option/);
  expect(() => parseQaArgs(["unexpected-positional"])).toThrow(/does not take positional arguments/);
  expect(() => parseQaArgs(["--screenshots"])).toThrow(/argument missing|requires a directory path/);
  expect(() => parseQaArgs(["--screenshots", "--json"])).toThrow(/ambiguous|requires a directory path/);
  expect(() => parseQaArgs(["--screenshots="])).toThrow(/requires a directory path/);
});

test("isTrackedOrigin and classifyResponseError filter to tracked origins with >= 400 status", () => {
  const origins = ["http://127.0.0.1:4242", "http://127.0.0.1:4243"];
  expect(isTrackedOrigin("http://127.0.0.1:4242/v1/board", origins)).toBe(true);
  expect(isTrackedOrigin("http://127.0.0.1:4243/s/qa-hero", origins)).toBe(true);
  expect(isTrackedOrigin("https://example.com/asset.js", origins)).toBe(false);
  expect(isTrackedOrigin("not-a-url", origins)).toBe(false);

  expect(classifyResponseError({ url: "http://127.0.0.1:4242/v1/board", status: 399, method: "GET" }, origins)).toBeNull();
  expect(classifyResponseError({ url: "https://example.com/missing", status: 404, method: "GET" }, origins)).toBeNull();
  expect(classifyResponseError({ url: "http://127.0.0.1:4242/v1/board", status: 400, method: "GET" }, origins)).toBe(
    "HTTP 400 GET http://127.0.0.1:4242/v1/board",
  );
  expect(classifyResponseError({ url: "http://127.0.0.1:4242/v1/marks", status: 500, method: "POST" }, origins)).toBe(
    "HTTP 500 POST http://127.0.0.1:4242/v1/marks",
  );
  expect(classifyResponseError({ url: "http://127.0.0.1:4243/s/missing", status: 404, method: "GET" }, origins)).toBe(
    "HTTP 404 GET http://127.0.0.1:4243/s/missing",
  );
});

test("buildQaReport and formatQaReport render passing and failing summaries", () => {
  const passing = buildQaReport(
    [
      { name: "board-load", ok: true, ms: 420, detail: "ready" },
      { name: "agent-live-render", ok: true, ms: 810, detail: "2 cards live" },
    ],
    [],
    ["/tmp/01-loaded.png", "/tmp/02-cards.png"],
    1230,
  );
  expect(passing.ok).toBe(true);
  expect(formatQaReport(passing)).toBe(
    [
      "PASS board-load              0.42s  ready",
      "PASS agent-live-render       0.81s  2 cards live",
      "Screenshots (2): /tmp/01-loaded.png, /tmp/02-cards.png",
      "QA PASSED: 2/2 steps, 0 browser errors in 1.23s.",
    ].join("\n"),
  );

  const stepFailed = buildQaReport([{ name: "board-load", ok: false, ms: 300, error: "timeout" }], [], [], 300);
  expect(stepFailed.ok).toBe(false);
  expect(formatQaReport(stepFailed)).toBe(
    ["FAIL board-load              0.30s  timeout", "QA FAILED: 0/1 steps, 0 browser errors in 0.30s."].join("\n"),
  );

  const errorOnly = buildQaReport(
    [{ name: "board-load", ok: true, ms: 100 }],
    [{ kind: "console", message: "ReferenceError: boom" }],
    [],
    100,
  );
  expect(errorOnly.ok).toBe(false);
  expect(formatQaReport(errorOnly)).toBe(
    [
      "PASS board-load              0.10s",
      "Browser errors (1):",
      "  - [console] ReferenceError: boom",
      "QA FAILED: 1/1 steps, 1 browser errors in 0.10s.",
    ].join("\n"),
  );
});

test("CLI rejects unknown options with exit code 2", () => {
  const run = spawnSync(process.execPath, ["scripts/qa.mjs", "--unknown"], { encoding: "utf8" });
  expect(run.status).toBe(2);
  expect(run.stderr).toContain("Unknown option");
});
