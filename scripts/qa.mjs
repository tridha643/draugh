#!/usr/bin/env node
/**
 * Real-browser Playwright QA / E2E verification harness for Draugh.
 * Boots a temporary Draugh server (built web/dist + isolated sandbox + temporary Kyber Postgres)
 * and verifies live SSE rendering, sandbox isolation, human-to-agent feedback, persistence, and board switching.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { startKyber } from "./kyber.mjs";

const STEP_TIMEOUT_MS = 15_000;
const STARTUP_TIMEOUT_MS = 20_000;

function qaFixture() {
  return {
    repoRoot: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    feedbackNote: "Tighten hero heading contrast",
    newBoardName: "QA Sprint Board",
    newBoardSlug: "qa-sprint-board",
  };
}

export function parseQaArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      screenshots: { type: "string" },
      json: { type: "boolean", default: false },
      headed: { type: "boolean", default: false },
    },
  });
  const screenshotsDir = values.screenshots ?? null;
  if (screenshotsDir !== null && (!screenshotsDir.trim() || screenshotsDir.startsWith("-"))) {
    throw new Error("--screenshots requires a directory path");
  }
  return { screenshotsDir, json: values.json, headed: values.headed };
}

export function isTrackedOrigin(url, origins) {
  const parsed = URL.parse(url);
  return parsed !== null && origins.includes(parsed.origin);
}

export function classifyResponseError(response, origins) {
  if (response.status < 400) return null;
  if (!isTrackedOrigin(response.url, origins)) return null;
  return `HTTP ${response.status} ${response.method} ${response.url}`;
}

export function buildQaReport(steps, errors, screenshots, totalMs) {
  return {
    ok: steps.every((step) => step.ok) && !errors.length,
    totalMs,
    steps,
    errors,
    screenshots,
  };
}

export function formatQaReport(report) {
  const lines = report.steps.map((step) => {
    const tag = step.ok ? "PASS" : "FAIL";
    const secs = `${(step.ms / 1000).toFixed(2)}s`;
    const note = step.ok ? step.detail : step.error;
    return `${tag} ${step.name.padEnd(22)} ${secs.padStart(6)}  ${note ?? ""}`.trimEnd();
  });
  if (report.screenshots.length) {
    lines.push(`Screenshots (${report.screenshots.length}): ${report.screenshots.join(", ")}`);
  }
  if (report.errors.length) {
    lines.push(`Browser errors (${report.errors.length}):`);
    for (const err of report.errors) lines.push(`  - [${err.kind}] ${err.message}`);
  }
  const passed = report.steps.filter((step) => step.ok).length;
  const status = report.ok ? "QA PASSED" : "QA FAILED";
  lines.push(`${status}: ${passed}/${report.steps.length} steps, ${report.errors.length} browser errors in ${(report.totalMs / 1000).toFixed(2)}s.`);
  return lines.join("\n");
}

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  return port;
}

async function apiJson(origin, method, path, { body, token, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.authorization = `Bearer ${token}`;
  else reqHeaders.origin = origin;
  if (body !== undefined) reqHeaders["content-type"] = "application/json";
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function assertCondition(condition, message) {
  if (!condition) throw new Error(message);
}

async function startTempServer({ repoRoot, databaseUrl, tempDir }) {
  const webDist = join(repoRoot, "web/dist");
  assertCondition(existsSync(join(webDist, "index.html")), `Missing built web assets at ${webDist}. Run "pnpm web:build" first.`);
  const [port, sandboxPort] = await Promise.all([freePort(), freePort()]);
  const boardDir = mkdtempSync(join(tempDir, "board-"));
  const apiOrigin = `http://127.0.0.1:${port}`;
  const sandboxOrigin = `http://127.0.0.1:${sandboxPort}`;
  const child = spawn(join(repoRoot, "scripts/draugh"), ["serve"], {
    cwd: repoRoot,
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache/ms-playwright"),
      DESK_DATABASE_URL: databaseUrl,
      DESK_BOARD_DIR: boardDir,
      DESK_PORT: String(port),
      DESK_SANDBOX_PORT: String(sandboxPort),
      DESK_WEB_DIST_DIR: webDist,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  await waitForServerReady(child, apiOrigin);
  return { apiOrigin, sandboxOrigin, stop: () => stopChild(child) };
}

function waitForServerReady(child, apiOrigin) {
  return new Promise((resolveReady, rejectReady) => {
    let log = "";
    const timer = setTimeout(() => rejectReady(new Error(`Draugh server timed out waiting for ${apiOrigin}: ${log}`)), STARTUP_TIMEOUT_MS);
    const cleanup = () => clearTimeout(timer);
    child.stderr.on("data", (chunk) => {
      log += chunk;
      if (!log.includes(`listening on ${apiOrigin}`)) return;
      cleanup();
      resolveReady();
    });
    child.once("exit", (code) => {
      cleanup();
      rejectReady(new Error(`Draugh server exited (${code}) before ready: ${log}`));
    });
  });
}

async function stopChild(child) {
  if (child.exitCode !== null || child.killed) return;
  child.kill("SIGTERM");
  const exited = await Promise.race([
    once(child, "exit").then(() => true),
    new Promise((done) => setTimeout(() => done(false), 3_000)),
  ]);
  if (!exited) {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
}

function attachBrowserGuard(page, origins) {
  const errors = [];
  page.on("pageerror", (error) => errors.push({ kind: "pageerror", message: error.message }));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push({ kind: "console", message: msg.text() });
  });
  page.on("response", (res) => {
    const message = classifyResponseError({ url: res.url(), status: res.status(), method: res.request().method() }, origins);
    if (message) errors.push({ kind: "http", message });
  });
  return {
    errors,
    assertClean(stepName) {
      if (errors.length === 0) return;
      const summary = errors.map((err) => `[${err.kind}] ${err.message}`).join("; ");
      throw new Error(`Browser errors during ${stepName}: ${summary}`);
    },
  };
}

async function runStep({ name, file, screenshotsDir, page, guard, screenshots }, fn) {
  const started = performance.now();
  try {
    const { detail, data } = await fn();
    guard.assertClean(name);
    let screenshot = null;
    if (screenshotsDir && file) {
      screenshot = join(screenshotsDir, file);
      await page.screenshot({ path: screenshot });
      screenshots.push(screenshot);
    }
    return { result: { name, ok: true, ms: Math.round(performance.now() - started), detail, screenshot }, data };
  } catch (error) {
    return {
      result: { name, ok: false, ms: Math.round(performance.now() - started), error: error instanceof Error ? error.message : String(error) },
      data: null,
    };
  }
}

async function stepBoardLoad(page, apiOrigin) {
  await page.goto(apiOrigin, { waitUntil: "domcontentloaded" });
  await page.locator(".canvas").waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await page.locator('[role="toolbar"][aria-label="Tools"]').waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await page.locator(".board-loading").waitFor({ state: "detached", timeout: STEP_TIMEOUT_MS });
  await page.locator('.status[data-status="live"]').waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  return { detail: "canvas, toolbar, and live sync ready", data: null };
}

async function verifyHeroSandbox(page, sandboxOrigin) {
  const iframe = page.locator('.card[data-card-id="qa-hero"] iframe.artifact-frame:not([data-loading])');
  await iframe.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  const [src, sandbox] = await Promise.all([iframe.getAttribute("src"), iframe.getAttribute("sandbox")]);
  assertCondition(src?.startsWith(`${sandboxOrigin}/s/qa-hero`), `Expected sandbox iframe src under ${sandboxOrigin}, got "${src}"`);
  assertCondition(sandbox === "allow-scripts", `Expected sandbox="allow-scripts", got "${sandbox}"`);
  const frame = page.frameLocator('.card[data-card-id="qa-hero"] iframe.artifact-frame');
  await frame.locator("h1").filter({ hasText: "QA Live Hero" }).waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await frame.locator("#qa-status").filter({ hasText: "Sandbox JS executed" }).waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
}

async function verifyCardsRendered(page, sandboxOrigin) {
  await page.locator('.card[data-card-id="qa-hero"]').waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await page.locator('.card[data-card-id="qa-notes"]').waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await verifyHeroSandbox(page, sandboxOrigin);
  const notesFrame = page.frameLocator('.card[data-card-id="qa-notes"] iframe.artifact-frame');
  await notesFrame.locator("h1").filter({ hasText: "QA Notes" }).waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
}

async function stepAgentLiveRender(page, { apiOrigin, sandboxOrigin, token }) {
  const heroHtml = [
    '<main data-qa="hero"><h1>QA Live Hero</h1><p id="qa-status">Booting</p></main>',
    '<script>document.getElementById("qa-status").textContent = "Sandbox JS executed";</script>',
  ].join("");
  await apiJson(apiOrigin, "PUT", "/v1/cards/qa-hero", {
    token,
    headers: { "if-none-match": "*", "idempotency-key": "qa-hero-create" },
    body: { kind: "html", title: "QA Hero", content: heroHtml },
  });
  const notesRes = await apiJson(apiOrigin, "PUT", "/v1/cards/qa-notes", {
    token,
    headers: { "if-none-match": "*", "idempotency-key": "qa-notes-create" },
    body: { kind: "md", title: "QA Notes", content: "# QA Notes\n\nLive markdown rendered via SSE." },
  });
  await verifyCardsRendered(page, sandboxOrigin);
  return { detail: "HTML + Markdown cards streamed live and rendered in isolated sandbox", data: { notesBaseVersion: notesRes.baseVersion } };
}

async function stepHumanMarkFeedback(page, { apiOrigin, token, notesBaseVersion }) {
  await page.locator('[data-dock-tool="note"] button').click();
  const heroCard = page.locator('.card[data-card-id="qa-hero"]');
  const box = await heroCard.boundingBox();
  assertCondition(box !== null, "qa-hero card bounding box unavailable");
  await page.mouse.click(box.x + box.width * 0.5, box.y + Math.min(80, box.height * 0.5));
  const textarea = page.locator(".mark-note textarea.mark-note__text").last();
  await textarea.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  const { feedbackNote } = qaFixture();
  await textarea.fill(feedbackNote);
  await textarea.press("Enter");
  const savedMark = page.locator('.mark-note[data-mark-id^="m"]').last();
  await savedMark.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  const markId = await savedMark.getAttribute("data-mark-id");
  const submitBtn = page.locator("button[data-send-agent]");
  await submitBtn.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await submitBtn.click();
  await page.locator("output.review-status").waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  const marksPage = await apiJson(apiOrigin, "GET", "/v1/marks", { token });
  const stored = marksPage.items.find((item) => item.id === markId);
  assertCondition(
    stored && stored.target?.cardId === "qa-hero" && stored.text === feedbackNote && stored.submittedAt !== null,
    `Stored mark mismatch: ${JSON.stringify(stored)}`,
  );
  const delivery = await apiJson(apiOrigin, "PUT", "/v1/cards/qa-notes", {
    token,
    headers: { "if-match": notesBaseVersion, "idempotency-key": "qa-notes-feedback-check" },
    body: { kind: "md", title: "QA Notes", content: "# QA Notes\n\nFeedback received by agent." },
  });
  const delivered = (delivery.userFeedback ?? []).some((item) => item.id === markId && item.text === feedbackNote);
  assertCondition(delivered, `Expected mark ${markId} in delivered userFeedback: ${JSON.stringify(delivery.userFeedback)}`);
  return { detail: `mark ${markId} created, submitted, stored, and delivered to agent`, data: { markId } };
}

async function stepPersistenceReload(page, { sandboxOrigin, markId }) {
  const { feedbackNote } = qaFixture();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('.status[data-status="live"]').waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await verifyCardsRendered(page, sandboxOrigin);
  const noteInput = page.locator(`.mark-note[data-mark-id="${markId}"] textarea.mark-note__text`);
  await noteInput.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  const persistedText = await noteInput.inputValue();
  assertCondition(persistedText === feedbackNote, `Expected persisted mark text "${feedbackNote}", got "${persistedText}"`);
  return { detail: `cards and mark ${markId} restored cleanly from Postgres`, data: null };
}

async function stepWorkspaceBoardSwitch(page, { apiOrigin }) {
  const { newBoardName, newBoardSlug } = qaFixture();
  const sidebar = page.locator('nav[aria-label="Projects and boards"]');
  if (!(await sidebar.isVisible())) {
    await page.locator('button[data-sidebar-toggle][aria-expanded="false"]').click();
    await sidebar.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  }
  await sidebar.locator('button[aria-label^="New board in "]').first().click();
  const nameInput = sidebar.locator('input[aria-label="Board name"]');
  await nameInput.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await nameInput.fill(newBoardName);
  await nameInput.press("Enter");
  await page.waitForURL((url) => url.searchParams.get("board") === newBoardSlug, { timeout: STEP_TIMEOUT_MS });
  await page.locator('nav[aria-label="Breadcrumb"] [aria-current="page"]').filter({ hasText: newBoardName }).waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await page.locator('.status[data-status="live"]').waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  const title = await page.title();
  assertCondition(title.includes(newBoardName), `Expected title to include "${newBoardName}", got "${title}"`);
  const workspace = await apiJson(apiOrigin, "GET", "/v1/workspace");
  assertCondition(workspace.boards.some((board) => board.id === newBoardSlug), `New board "${newBoardSlug}" missing from workspace API`);
  return { detail: `created and switched to board "${newBoardSlug}"`, data: null };
}

async function resolveDatabase() {
  const existing = process.env.DRAUGH_TEST_DATABASE_URL?.trim();
  if (existing) return { url: existing, stop: () => {} };
  return startKyber("fast");
}

async function runQa(options) {
  const { repoRoot } = qaFixture();
  const started = performance.now();
  const tempDir = mkdtempSync(join(tmpdir(), "draugh-qa-"));
  const screenshots = [];
  const steps = [];
  let db = null;
  let server = null;
  let browser = null;
  let guard = { errors: [] };
  if (options.screenshotsDir) mkdirSync(options.screenshotsDir, { recursive: true });
  try {
    db = await resolveDatabase();
    server = await startTempServer({ repoRoot, databaseUrl: db.url, tempDir });
    const { token } = await apiJson(server.apiOrigin, "POST", "/auth/grants", {
      body: { instance: "qa-agent@local", write: true, edit: true },
    });
    browser = await chromium.launch({ headless: !options.headed });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    // Avoid external CDN flake (e.g. Docker veth ERR_NETWORK_CHANGED or offline CI) while keeping app/sandbox errors strict.
    await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
      route.fulfill({ status: 200, contentType: "text/css", body: "" }),
    );
    const page = await context.newPage();
    guard = attachBrowserGuard(page, [server.apiOrigin, server.sandboxOrigin]);
    const ctx = { screenshotsDir: options.screenshotsDir, page, guard, screenshots };
    const plan = [
      ["board-load", "01-loaded.png", () => stepBoardLoad(page, server.apiOrigin)],
      ["agent-live-render", "02-cards-live.png", () => stepAgentLiveRender(page, { ...server, token })],
      ["human-mark-feedback", "03-mark-feedback.png", (prev) => stepHumanMarkFeedback(page, { apiOrigin: server.apiOrigin, token, ...prev })],
      ["persistence-reload", "04-persisted-reload.png", (prev) => stepPersistenceReload(page, { sandboxOrigin: server.sandboxOrigin, ...prev })],
      ["workspace-board-switch", "05-new-board.png", () => stepWorkspaceBoardSwitch(page, { apiOrigin: server.apiOrigin })],
    ];
    let carry = {};
    for (const [name, file, fn] of plan) {
      const { result, data } = await runStep({ ...ctx, name, file }, () => fn(carry));
      steps.push(result);
      if (!result.ok) break;
      if (data) carry = { ...carry, ...data };
    }
    return buildQaReport(steps, guard.errors, screenshots, Math.round(performance.now() - started));
  } finally {
    await browser?.close().catch(() => {});
    await server?.stop().catch(() => {});
    try { db?.stop(); } catch {}
    rmSync(tempDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  let options;
  try {
    options = parseQaArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  const report = await runQa(options);
  console.log(options.json ? JSON.stringify(report, null, 2) : formatQaReport(report));
  process.exit(report.ok ? 0 : 1);
}
