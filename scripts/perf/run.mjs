#!/usr/bin/env node
// Perf & contract-lock orchestrator: manages temporary Kyber Postgres + Draugh server + k6 + contract lock.
// Never touches live .board/ data.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runContract } from "./contract.mjs";
import { seedServer } from "./seed.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PERF_DIR = resolve(REPO_ROOT, "scripts/perf");
const API_PORT = Number(process.env.PERF_API_PORT ?? "4342");
const SANDBOX_PORT = Number(process.env.PERF_SANDBOX_PORT ?? "4343");
const API_URL = `http://127.0.0.1:${API_PORT}`;
const SANDBOX_URL = `http://127.0.0.1:${SANDBOX_PORT}`;
const KYBER_IMAGE = "ghcr.io/reylosql/kyber:18@sha256:8f9aedb7e35574429e8fb4cb9bda98a7222ad682ca9b2f15c93bdf12dbd4dba5";

const readProcCpuMs = (pid) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const afterComm = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return (Number(afterComm[11]) + Number(afterComm[12])) * 10;
  } catch {
    return null;
  }
};

const readPgStats = async (sql) => {
  const [db] = await sql`select xact_commit, blks_hit, blks_read from pg_stat_database where datname = current_database()`;
  const tables = await sql`select relname, seq_scan, idx_scan from pg_stat_user_tables where relname like 'draugh_%'`;
  return {
    xactCommit: Number(db.xact_commit),
    tables: Object.fromEntries(tables.map((t) => [t.relname, { seq: Number(t.seq_scan), idx: Number(t.idx_scan) }])),
  };
};

const waitForPg = async (id) => {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const check = spawnSync("docker", ["exec", id, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres"]);
    if (check.status === 0) {
      const portOut = execFileSync("docker", ["port", id, "5432/tcp"], { encoding: "utf8" }).trim();
      return new URL(`tcp://${portOut}`).port;
    }
    await delay(250);
  }
  throw new Error("Perf Kyber Postgres did not become ready");
};

const startPerfKyber = async () => {
  const password = randomBytes(24).toString("hex");
  const id = execFileSync(
    "docker",
    ["run", "-d", "--label", "draugh.perf.session=1", "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", KYBER_IMAGE],
    { encoding: "utf8", env: { ...process.env, POSTGRES_PASSWORD: password } },
  ).trim();
  const stop = () => spawnSync("docker", ["rm", "-fv", id], { stdio: "ignore" });
  try {
    const port = await waitForPg(id);
    return { id, url: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`, stop };
  } catch (err) {
    stop();
    throw err;
  }
};

const waitForHealth = async (url, timeoutMs = 20_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}/health`);
};

const serverEnv = (dbUrl, boardDir) => ({
  ...process.env,
  DESK_DATABASE_URL: dbUrl,
  DESK_BOARD_DIR: boardDir,
  DESK_HOST: "127.0.0.1",
  DESK_PORT: String(API_PORT),
  DESK_SANDBOX_PORT: String(SANDBOX_PORT),
  DESK_TAILNET_ONLY: "0",
  DESK_PUBLIC_READ: "off",
  DESK_TAILSCALE_SERVE: "1",
  DESK_TAILSCALE_LOGINS: "owner@example.com",
  DESK_X_PROFILE_DIR: "",
});

const startServer = async ({ dbUrl, boardDir }) => {
  const child = spawn(process.execPath, [resolve(REPO_ROOT, "src/main.ts"), "serve"], {
    cwd: REPO_ROOT,
    env: serverEnv(dbUrl, boardDir),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
  });
  const exited = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  });
  try {
    await Promise.race([
      waitForHealth(API_URL),
      exited.then(({ code, signal }) => {
        throw new Error(`Server exited early (code=${code}, signal=${signal}):\n${stderr}`);
      }),
    ]);
    await waitForHealth(SANDBOX_URL);
  } catch (err) {
    child.kill("SIGTERM");
    throw err;
  }
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([exited, delay(5000).then(() => child.kill("SIGKILL"))]);
  };
  return { child, stop };
};

const k6EnvArgs = (opts) => {
  const pairs = [
    ["PERF_MANIFEST", "/work/manifest.json"],
    ["PERF_SUMMARY_OUT", `/work/${opts.summaryOut}`],
    ["PERF_RATE", opts.rate],
    ["PERF_DURATION", opts.duration],
    ["PERF_WARMUP_RATE", opts.warmupRate],
    ["PERF_WARMUP_DURATION", opts.warmupDuration],
  ];
  return pairs.flatMap(([k, v]) => (v ? ["-e", `${k}=${v}`] : []));
};

const k6UserArgs = () => (process.getuid ? ["-u", `${process.getuid()}:${process.getgid()}`] : []);

const runK6 = (opts) =>
  new Promise((resolveRun, rejectRun) => {
    const args = [
      "run",
      "--rm",
      "--network",
      "host",
      ...k6UserArgs(),
      "-v",
      `${PERF_DIR}:/scripts:ro`,
      "-v",
      `${opts.sessionDir}:/work`,
      ...k6EnvArgs(opts),
      "grafana/k6:latest",
      "run",
      "--quiet",
      "/scripts/load.k6",
    ];
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => process.stdout.write(d));
    child.stderr.on("data", (d) => process.stderr.write(d));
    child.once("error", rejectRun);
    child.once("exit", (code) => {
      if (code !== 0) rejectRun(new Error(`k6 exited with code ${code}`));
      else resolveRun(JSON.parse(readFileSync(join(opts.sessionDir, opts.summaryOut), "utf8")));
    });
  });

const readSession = (sessionDir) => JSON.parse(readFileSync(join(sessionDir, "session.json"), "utf8"));

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const assertContract = (label, res) => {
  if (!res.ok) fail(`CONTRACT LOCK FAILED (${label}): ${JSON.stringify(res.failures, null, 2)}`);
};

const checkBound = (value, limit, label) => {
  if (limit !== undefined && value > limit) fail(`REGRESSION: ${label} ${value} exceeded ${limit}`);
};

const assertThresholds = (summary, maxAllP99, maxDropped) => {
  checkBound(summary.all.errRate, 0, "error rate (%)");
  checkBound(summary.droppedIterations, maxDropped, "dropped iterations");
  checkBound(summary.all.p99, maxAllP99, "overall p99 (ms)");
};

const idxScans = (stats, table) => stats.tables[table]?.idx ?? 0;

const cpuDelta = (before, after) => (before === null || after === null ? null : after - before);

const computeTelemetry = (before, after, loadBefore, loadAfter, cpuBefore, cpuAfter) => ({
  loadAvg1m: [Number(loadBefore.toFixed(2)), Number(loadAfter.toFixed(2))],
  serverCpuMs: cpuDelta(cpuBefore, cpuAfter),
  pgXactCommit: after.xactCommit - before.xactCommit,
  pgBoardsIdxScans: idxScans(after, "draugh_boards") - idxScans(before, "draugh_boards"),
  pgHistoryIdxScans: idxScans(after, "draugh_history") - idxScans(before, "draugh_history"),
});

const cmdInit = async (sessionDir) => {
  mkdirSync(sessionDir, { recursive: true });
  const boardDir = join(sessionDir, "board");
  mkdirSync(boardDir, { recursive: true });
  const db = await startPerfKyber();
  const server = await startServer({ dbUrl: db.url, boardDir });
  try {
    const manifestPath = join(sessionDir, "manifest.json");
    const manifest = await seedServer({ apiUrl: API_URL, sandboxUrl: SANDBOX_URL, manifestPath });
    const snapshotPath = join(sessionDir, "contract-lock.json");
    const contract = await runContract({ manifest, snapshotPath, mode: "record" });
    writeFileSync(
      join(sessionDir, "session.json"),
      `${JSON.stringify({ containerId: db.id, dbUrl: db.url, boardDir, manifestPath, snapshotPath, createdAt: new Date().toISOString() }, null, 2)}\n`,
    );
    console.log(JSON.stringify({ ok: true, sessionDir, contract, boards: manifest.boards.length }));
  } finally {
    await server.stop();
  }
};

const runLoadContract = async (manifest, snapshotPath, delayMs) => {
  await delay(delayMs);
  return runContract({ manifest, snapshotPath, mode: "verify" });
};

const cmdMeasure = async (sessionDir, opts) => {
  const session = readSession(sessionDir);
  const manifest = JSON.parse(readFileSync(session.manifestPath, "utf8"));
  const sql = postgres(session.dbUrl, { onnotice: () => {}, max: 2 });
  const server = await startServer({ dbUrl: session.dbUrl, boardDir: session.boardDir });
  try {
    const idle = await runContract({ manifest, snapshotPath: session.snapshotPath, mode: "verify" });
    assertContract("idle", idle);
    const loadBefore = loadavg()[0];
    const cpuBefore = readProcCpuMs(server.child.pid);
    const pgBefore = await readPgStats(sql);
    const loadContract = opts.contractUnderLoad ? runLoadContract(manifest, session.snapshotPath, 5000) : null;
    const summaryFile = opts.out ?? "last-summary.json";
    const summary = await runK6({ ...opts, sessionDir, summaryOut: summaryFile });
    const meta = computeTelemetry(
      pgBefore,
      await readPgStats(sql),
      loadBefore,
      loadavg()[0],
      cpuBefore,
      readProcCpuMs(server.child.pid),
    );
    console.log("Telemetry:", JSON.stringify(meta));
    writeFileSync(join(sessionDir, summaryFile), `${JSON.stringify({ ...summary, telemetry: meta }, null, 2)}\n`);
    if (loadContract !== null) {
      const underLoad = await loadContract;
      assertContract("under load", underLoad);
      console.log(`Contract lock passed idle (${idle.cases} cases) AND under load (${underLoad.cases} cases).`);
    } else {
      console.log(`Contract lock passed idle (${idle.cases} cases).`);
    }
    assertThresholds(summary, opts.maxAllP99, undefined);
  } finally {
    await server.stop();
    await sql.end();
  }
};

const CI_DEFAULTS = { rate: "400", duration: "10s", warmupRate: "150", warmupDuration: "3s" };

const ciK6Opts = (workDir, opts) => ({
  ...CI_DEFAULTS,
  ...opts,
  sessionDir: workDir,
  summaryOut: "ci-summary.json",
});

const runCiAgainstServer = async (workDir, opts) => {
  const manifestPath = join(workDir, "manifest.json");
  const snapshotPath = join(workDir, "contract-lock.json");
  const manifest = await seedServer({ apiUrl: API_URL, sandboxUrl: SANDBOX_URL, manifestPath });
  const rec = await runContract({ manifest, snapshotPath, mode: "record" });
  console.log(`Seeded and recorded ${rec.cases} contract cases.`);
  const loadContract = runLoadContract(manifest, snapshotPath, 4000);
  const summary = await runK6(ciK6Opts(workDir, opts));
  const underLoad = await loadContract;
  assertContract("under load", underLoad);
  assertThresholds(summary, opts.maxAllP99 ?? 25, 10);
  console.log(
    JSON.stringify({
      ok: true,
      allP50: summary.all.p50,
      allP95: summary.all.p95,
      allP99: summary.all.p99,
      contractCasesUnderLoad: underLoad.cases,
    }),
  );
};

const cmdCi = async (opts) => {
  const workDir = mkdtempSync(join(tmpdir(), "draugh-perf-ci-"));
  const boardDir = join(workDir, "board");
  mkdirSync(boardDir, { recursive: true });
  const db = await startPerfKyber();
  try {
    const server = await startServer({ dbUrl: db.url, boardDir });
    try {
      await runCiAgainstServer(workDir, opts);
    } finally {
      await server.stop();
    }
  } finally {
    db.stop();
    rmSync(workDir, { recursive: true, force: true });
  }
};

const cmdCleanup = (sessionDir) => {
  if (!existsSync(sessionDir)) return;
  const sessionFile = join(sessionDir, "session.json");
  if (existsSync(sessionFile)) {
    const session = readSession(sessionDir);
    if (session.containerId) spawnSync("docker", ["rm", "-fv", session.containerId], { stdio: "inherit" });
  }
  rmSync(sessionDir, { recursive: true, force: true });
  console.log(`Cleaned up ${sessionDir}`);
};

const VALUE_FLAGS = {
  "--session": "session",
  "--out": "out",
  "--rate": "rate",
  "--duration": "duration",
  "--warmup-rate": "warmupRate",
  "--warmup-duration": "warmupDuration",
  "--max-all-p99": "maxAllP99",
};

const applyFlag = (out, arg, next) => {
  if (arg === "--contract-under-load") {
    out.contractUnderLoad = true;
    return 0;
  }
  const key = VALUE_FLAGS[arg];
  if (key === undefined) return 0;
  out[key] = key === "maxAllP99" ? Number(next) : next;
  return 1;
};

const parseFlags = (argv) => {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) i += applyFlag(out, argv[i], argv[i + 1]);
  return out;
};

const COMMANDS = {
  init: (dir) => cmdInit(dir),
  measure: (dir, opts) => cmdMeasure(dir, opts),
  ci: (_dir, opts) => cmdCi(opts),
  cleanup: (dir) => cmdCleanup(dir),
};

const [cmd, ...rest] = process.argv.slice(2);
const opts = parseFlags(rest);
const sessionDir = opts.session ?? "/tmp/draugh-perf-session";
const handler = COMMANDS[cmd];
if (!handler) {
  console.error("Usage: node scripts/perf/run.mjs <init|measure|ci|cleanup> [options]");
  process.exit(2);
}
await handler(sessionDir, opts);
