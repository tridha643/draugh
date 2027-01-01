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

test("parseQaArgs rejects unknown flags and missing screenshot paths", () => {
  expect(() => parseQaArgs(["--unknown"])).toThrow(/Unknown option/);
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

  expect(classifyResponseError({ url: "http://127.0.0.1:4242/v1/board", status: 200, method: "GET" }, origins)).toBeNull();
  expect(classifyResponseError({ url: "https://example.com/missing", status: 404, method: "GET" }, origins)).toBeNull();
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
    ["/tmp/01-loaded.png"],
    1230,
  );
  expect(passing.ok).toBe(true);
  const passText = formatQaReport(passing);
  expect(passText).toContain("PASS board-load");
  expect(passText).toContain("PASS agent-live-render");
  expect(passText).toContain("Screenshots (1): /tmp/01-loaded.png");
  expect(passText).toContain("QA PASSED: 2/2 steps, 0 browser errors in 1.23s.");

  const failing = buildQaReport(
    [{ name: "board-load", ok: false, ms: 300, error: "timeout" }],
    [{ kind: "console", message: "ReferenceError: boom" }],
    [],
    300,
  );
  expect(failing.ok).toBe(false);
  const failText = formatQaReport(failing);
  expect(failText).toContain("FAIL board-load");
  expect(failText).toContain("timeout");
  expect(failText).toContain("Browser errors (1):");
  expect(failText).toContain("[console] ReferenceError: boom");
  expect(failText).toContain("QA FAILED: 0/1 steps, 1 browser errors in 0.30s.");
});
