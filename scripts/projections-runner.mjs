import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { publish } from "./projections-card.mjs";

const usage = `draugh projections --board <id> --card <id> --file <saved-comparison.json, or - for stdin>
draugh projections --board <id> --card <id> --repo <dir> --projection <id> [--before HEAD] [--after working-tree] [--watch]

Use --url or DRAUGH_URL (default http://127.0.0.1:4242) and DRAUGH_TOKEN.
Requires GitHub Next Projections 0.12.0 or newer on PATH or PROJECTIONS_BIN.
Uploads the interactive Projections page as a workspace asset and refreshes one HTML Card.`;

function options(args) {
  const string = { type: "string" };
  const { values: o } = parseArgs({
    args,
    options: {
      board: string,
      card: string,
      file: string,
      repo: string,
      projection: string,
      before: { ...string, default: "HEAD" },
      after: { ...string, default: "working-tree" },
      url: { ...string, default: process.env.DRAUGH_URL || "http://127.0.0.1:4242" },
      watch: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  return o;
}

function validateFlags(o) {
  const slug = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  if (![o.board, o.card].every((id) => typeof id === "string" && slug.test(id))) throw Error(usage);
  if (o.file ? o.repo || o.watch || o.projection : !o.repo || !o.projection) throw Error(usage);
}

function origin(url) {
  const target = new URL(url);
  if (
    target.search ||
    target.hash ||
    target.username ||
    target.password ||
    (target.protocol !== "https:" &&
      !(target.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)))
  )
    throw Error("Use a loopback or HTTPS Draugh URL without credentials, query or fragment.");
  return target.href.replace(/\/$/, "");
}

function comparison(doc) {
  if (doc?.format !== "projections.comparison" || doc.version !== 0)
    throw Error("Expected projections.comparison version 0");
  return doc;
}

function saved(file, bin, env) {
  const input = readFileSync(file === "-" ? 0 : file);
  if (input.length > 16_777_216) throw Error("Comparison exceeds the 16 MiB asset limit");
  const doc = comparison(JSON.parse(input));
  const validation = spawnSync(bin, ["validate", "-", "--quiet"], { input, env, encoding: "utf8", timeout: 30000 });
  if (validation.error) throw validation.error;
  if (validation.status !== 0) throw Error("Invalid saved comparison: " + validation.stderr.trim());
  return doc;
}

// The CLI draws the page with the projection's real renderer, for a sandboxed frame without network access.
function drawPage(doc, bin, env) {
  const dir = mkdtempSync(join(tmpdir(), "draugh-projection-"));
  try {
    const page = join(dir, "page.html");
    writeFileSync(join(dir, "comparison.json"), JSON.stringify(doc));
    const args = ["show", "--from", join(dir, "comparison.json"), "--pr-artifact", page];
    const result = spawnSync(bin, args, { env, encoding: "utf8", timeout: 60000, stdio: ["ignore", "ignore", "pipe"] });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error("Projections could not draw the page: " + result.stderr.trim());
    return readFileSync(page, "utf8");
  } finally {
    rmSync(dir, { recursive: true });
  }
}

function service(repo, bin, env) {
  const proc = spawn(bin, ["serve", "--stdio", "-C", repo], { stdio: ["pipe", "pipe", "inherit"], env });
  // The client issues one request at a time. Notifications can arrive between replies.
  let next = 0,
    generation = 0,
    pending,
    failure;
  function fail(error) {
    failure = error;
    pending?.reject(error);
  }
  proc.on("error", fail);
  proc.stdin.on("error", fail);
  proc.once("exit", () => fail(Error("Projections exited")));
  createInterface({ input: proc.stdout }).on("line", (line) => {
    try {
      const msg = JSON.parse(line);
      if (msg.method === "changes") generation = Math.max(generation, msg.params.generation);
      if (!pending || msg.id !== next) return;
      if (msg.error) pending.reject(Error(msg.error.message));
      else pending.resolve(msg.result);
    } catch (error) {
      fail(error);
    }
  });
  async function rpc(method, params) {
    if (failure) throw failure;
    const id = ++next;
    pending = Promise.withResolvers();
    const timer = setTimeout(() => pending.reject(Error("Projections timed out")), 35000);
    try {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return await pending.promise;
    } finally {
      clearTimeout(timer);
      pending = undefined;
    }
  }
  async function api(path, body) {
    const result = await rpc("request", { path, method: body ? "POST" : "GET", body });
    if (result.status >= 400)
      throw Error(
        `Projections ${path} returned ${result.status}: ${String(JSON.stringify(result.body)).slice(0, 300)}`,
      );
    return result.body;
  }
  return { initialize: () => rpc("initialize"), api, generation: () => generation, close: () => proc.kill() };
}

async function compare({ api }, { projection, before, after }, current) {
  const { policies } = await api("/api/definitions?ref=working-tree");
  const policy = policies.find((p) => p.id === projection);
  if (!policy) throw Error(`Unknown projection ${projection}. Use projections explore --list in the repository.`);
  if (policy.requiresTrust)
    throw Error(`${projection} requires repository execution. Import an independently prepared comparison instead.`);
  const { id } = await api("/api/jobs", { projectionId: projection, before, after });
  const job = "/api/jobs/" + encodeURIComponent(id);
  while (current()) {
    const { comparison: doc, status, diagnostics } = await api(job);
    if (status === "completed") return comparison(doc);
    if (!["queued", "running", "pending"].includes(status))
      throw Error(`Comparison ${status}: ${String(JSON.stringify(diagnostics)).slice(0, 350)}`);
    await wait(200);
  }
  await api(job + "/cancel", {});
}

async function refresh(runner, o, current) {
  const doc = await compare(runner, o, current);
  if (!current()) return false;
  if (o.after === "working-tree") {
    const identity = await runner.api("/api/identity?projection=" + encodeURIComponent(o.projection));
    if (
      identity.tree !== doc.after.provenance.execution.tree ||
      identity.definitionDigest !== doc.after.provenance.definitionDigest
    )
      throw Error("Working tree changed during comparison");
  }
  await publish(o, doc, current);
  return current();
}

async function run(o, bin, env) {
  const runner = service(o.repo, bin, env);
  try {
    const info = await runner.initialize();
    if (info.protocol !== 1 || info.trusted || info.mode !== "repository")
      throw Error("Expected untrusted repository mode and protocol 1");
    let since = 0;
    do {
      // Long-poll from the last compared generation even when notifications coalesce.
      // A full comparison also covers an incomplete history or a restarted runner.
      const change = await runner.api("/api/changes?since=" + since);
      if (since === change.generation && change.complete) continue;
      since = change.generation;
      const current = () => runner.generation() <= since;
      if ((await refresh(runner, o, current)) && !o.watch) return;
    } while (true);
  } finally {
    runner.close();
  }
}

async function markStale(o) {
  try {
    await publish(o, null);
  } catch (error) {
    // If the Board is down or someone saved the Card first, the next refresh tries again.
    if (!error.cause && error.name !== "TimeoutError" && error.status !== 409 && !(error.status >= 500)) throw error;
  }
}

export async function projections(args) {
  const o = options(args);
  if (o.help) return console.log(usage);
  validateFlags(o);
  o.url = origin(o.url);
  const bin = process.env.PROJECTIONS_BIN || "projections";
  const env = { ...process.env };
  delete env.DRAUGH_TOKEN;
  delete env.DRAUGH_EXE_DEV_TOKEN;
  o.draw = (doc) => drawPage(doc, bin, env);
  if (o.file) return publish(o, saved(o.file, bin, env));
  o.repo = realpathSync(o.repo);
  for (;;) {
    try {
      return await run(o, bin, env);
    } catch (error) {
      if (!o.watch || error.code === "ENOENT") throw error;
      console.error(error.message, "Retrying in 5 seconds.");
      await markStale(o);
      await wait(5000);
    }
  }
}
