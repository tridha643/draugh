import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { afterEach, expect, test, vi } from "vitest";
import { cardMarkup } from "../src/adapters/chromium/mark-crop.ts";
import { publish } from "./projections-card.mjs";
import { projections } from "./projections-runner.mjs";

const page = "<!doctype html><p>Drawn by Projections</p>";
const opts = {
  url: "http://127.0.0.1:1",
  board: "demo",
  card: "changes",
  repo: "/repo",
  projection: "workspace-dependencies",
  draw: () => page,
};
function comparison(label = "postgres") {
  const side = (commit, entities) => ({
    projection: { id: "workspace-dependencies", title: "Dependencies" },
    extraction: { entities, relationships: [] },
    provenance: { revision: { commit }, execution: { tree: commit } },
    digest: commit,
  });
  return {
    format: "projections.comparison",
    version: 0,
    before: side("a", []),
    after: side("b", [{ id: "package:postgres", label }]),
    comparison: { changes: [{ collection: "entities", status: "added", before: [], after: ["package:postgres"] }] },
  };
}

function upload(state, url, body, type) {
  expect(url).toBe(opts.url + "/v1/assets");
  if (type === "application/json") {
    state.data = JSON.parse(body);
    return Response.json({ url: "/a/data.json" });
  }
  expect(type).toBe("text/plain");
  state.uploads++;
  state.page = body;
  return Response.json({ url: "/a/page.txt" });
}

function expectRequest(token, { method, headers, redirect }) {
  expect(headers.Authorization).toBe(token ? "Bearer " + token : undefined);
  expect(headers["X-Exedev-Authorization"]).toBe(token ? "Bearer exe" : undefined);
  if (method !== "POST") expect(headers["Content-Type"]).toBe("application/json");
  expect(redirect).toBe("error");
}

function board(token = "test") {
  vi.stubEnv("DRAUGH_TOKEN", token);
  vi.stubEnv("DRAUGH_EXE_DEV_TOKEN", token && "exe");
  const state = { writes: [], uploads: 0, others: [] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, { method, headers, body, redirect }) => {
    expectRequest(token, { method, headers, redirect });
    if (method === "POST") return upload(state, url, body, headers["Content-Type"]);
    if (url === opts.url + "/v1/board?board=demo" && method === "GET") return Response.json({ cards: state.others });
    const path = opts.url + "/v1/cards/changes?board=demo";
    if (method === "GET") {
      expect(url).toBe(path + "&raw=1");
      return state.card ? Response.json(state.card) : new Response(null, { status: 404 });
    }
    expect(method).toBe("PUT");
    expect(url).toBe(path);
    expect(headers["Idempotency-Key"]).toMatch(/^[a-f0-9-]{36}$/);
    expect(headers[state.card ? "If-Match" : "If-None-Match"]).toBe(state.card?.baseVersion ?? "*");
    state.writes.push(JSON.parse(body));
    state.card = { ...state.writes.at(-1), baseVersion: "v" + state.writes.length };
    return Response.json({ rev: state.writes.length });
  });
  return state;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("refreshes one Card, avoiding duplicate writes and treating titles as data", async () => {
  const state = board();
  const doc = comparison();
  doc.after.projection.title = "</script><script>alert(1)</script>";
  await publish(opts, doc);
  expect(state.page).toBe(page);
  expect(state.card.content).not.toContain("<script>alert(1)");
  expect(state.card.content).toContain('data-src="/a/page.txt"');
  expect(state.card.content).toContain('"data":"/a/data.json"');
  expect(state.card.content).toMatch(/<\/style>\s*<main>/);
  expect(state.data).toEqual(doc);
  doc.after.provenance.execution.at = "a later date";
  await publish(opts, doc);
  expect(state.uploads).toBe(1);
  expect(state.writes).toHaveLength(1);
  await publish(opts, comparison());
  expect(state.writes[1]).not.toHaveProperty("frame");
  expect(state.writes[1]).not.toHaveProperty("title");
  await publish(opts, null);
  expect(state.card.content).toContain("Refresh interrupted");
  await publish(opts, comparison());
  expect(state.card.content).not.toContain("Refresh interrupted");
  expect(state.card.content).toContain('"stale":false');
  expect(state.uploads).toBe(2);
  const { content } = state.card;
  for (const edited of [content + "<footer>My edit</footer>", "<h1>My edit</h1>" + content]) {
    state.card.content = edited;
    await expect(publish(opts, doc)).rejects.toThrow("edited locally");
  }
  expect(state.writes).toHaveLength(4);
});

test("starts a wide Card right of the others", async () => {
  const state = board();
  await publish(opts, comparison());
  expect(state.card).toMatchObject({ title: "Dependencies", frame: { x: 0, y: 0, w: 1120, h: 760 } });
  state.card = undefined;
  state.others = [{ frame: { x: 900, y: 40, w: 640 } }, { frame: { x: 0, y: 0, w: 640 } }];
  await publish(opts, comparison());
  expect(state.card.frame).toEqual({ x: 1660, y: 40, w: 1120, h: 760, heightMode: "fixed" });
});

test("never commits a result invalidated during asset upload, or replaces an unrelated Card", async () => {
  const state = board();
  await publish(opts, comparison(), () => !state.uploads);
  expect(state.writes).toHaveLength(0);
  state.card = { content: '<div id="projection">My notes</div>' };
  await expect(publish(opts, comparison())).rejects.toThrow("not a projection");
});

test("cancels an obsolete stdio job, catches up across a gap and publishes only the latest tree", async (t) => {
  const state = board();
  const dir = mkdtempSync(join(tmpdir(), "draugh-projections-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "mock.mjs");
  vi.stubEnv("PROJECTIONS_BIN", bin);
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import {createInterface} from "node:readline";
import {readFileSync, writeFileSync} from "node:fs";
if(process.argv[2]==="show"){
  if(process.argv[3]!=="--from" || process.argv[5]!=="--pr-artifact")process.exit(1);
  writeFileSync(process.argv[6], "page of "+JSON.parse(readFileSync(process.argv[4],"utf8")).after.extraction.entities[0].label);
  process.exit();
}
if(process.env.DRAUGH_TOKEN || process.argv.includes("--trust"))process.exit(1);
let job=0, cancelled=false;
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  const path=params?.path;
  const send=body=>console.log(JSON.stringify({id,result:{status:200,body}}));
  if(method==="initialize")console.log(JSON.stringify({id,result:{mode:"repository",protocol:1,trusted:false}}));
  else if(path==="/api/changes?since=0")send({generation:1,complete:true});
  else if(path==="/api/changes?since=1" && cancelled)send({generation:79,complete:false});
  else if(path.startsWith("/api/definitions"))send({policies:[{id:"workspace-dependencies",requiresTrust:false}]});
  else if(path==="/api/jobs"){
    if(!job)console.log(JSON.stringify({method:"changes",params:{generation:79}}));
    send({id:++job});
  }
  else if(path==="/api/jobs/1/cancel"){cancelled=true;send({})}
  else if(path==="/api/jobs/2")send({status:"completed",comparison:${JSON.stringify(comparison())}});
  else if(path.startsWith("/api/identity"))send({tree:"b"});
  else process.exit(1);
}`,
    { mode: 0o700 },
  );
  await projections([
    "--url",
    opts.url,
    "--board",
    opts.board,
    "--card",
    opts.card,
    "--repo",
    dir,
    "--projection",
    "workspace-dependencies",
  ]);
  expect(state.writes).toHaveLength(1);
  expect(state.page).toBe("page of postgres");
});

test("refuses stale cross-repository writes, other projection ids and changes to the Card kind", async () => {
  const state = board();
  await publish(opts, null);
  await publish(opts, comparison(), () => false);
  expect(state.uploads).toBe(0);
  expect(state.writes).toHaveLength(0);
  await publish(opts, comparison());
  await publish({ ...opts, repo: "/elsewhere" }, null);
  const other = comparison();
  other.after.projection.id = "other";
  await expect(publish(opts, other)).rejects.toThrow("another Card ID");
  state.card.kind = "md";
  await expect(publish(opts, comparison())).rejects.toThrow("edited locally");
  expect(state.writes).toHaveLength(1);
});

test("accepts a page at the 16 MiB byte limit and rejects an extra byte before upload", async () => {
  const state = board();
  const size = 16 * 1024 * 1024;
  await publish({ ...opts, draw: () => "x".repeat(size) }, comparison());
  const doc = comparison();
  doc.after.digest = "c";
  await expect(publish({ ...opts, draw: () => "é" + "x".repeat(size - 1) }, doc)).rejects.toThrow("16 MiB");
  expect(state.uploads).toBe(1);
});

test("surfaces failed uploads including 404, keeping a bounded HTTP error", async () => {
  const state = board();
  fetch
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response("x".repeat(300), { status: 404 }));
  await expect(publish(opts, comparison())).rejects.toMatchObject({
    status: 404,
    message: "Draugh POST /v1/assets returned 404: " + "x".repeat(240),
  });
  expect(state.writes).toHaveLength(0);
});

// Speaks the Projections embedding protocol, and stays covered for a moment after it answers.
const projectionsPage = (anchor) => `<!doctype html><div class="projections-loading"></div><p></p><script>
const tell = (type, more) => parent.postMessage({ protocol: "projections-embed", version: 1, type, ...more }, "*");
addEventListener("message", ({ data }) => {
  if (data.type === "theme") document.querySelector("p").textContent = data.colorMode + " " + data.tokens["bgColor-default"];
  if (data.type !== "hello") return;
  tell("ready");
  tell("selection", { anchor: "${anchor}", label: "postgres", rect: { x: 10, y: 20, width: 30, height: 40 } });
  setTimeout(() => document.querySelector("div").remove(), 300);
});
</script>`;

test.each([
  ["live", "short", "deps.after.pg", "projection:deps.after.pg"],
  ["snapshot", "longest whole", "a".repeat(190), "projection:" + "a".repeat(190)],
  ["snapshot", "shortened", "a".repeat(191), expect.stringMatching(/^projection:a{150}~\d+$/)],
])("draws the page in a %s Card, themed and with the selected item markable by its %s name", async (mode, _, anchor, target) => {
  const state = board();
  await publish(opts, comparison());
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage();
    const html = projectionsPage(anchor);
    const headers = { "Access-Control-Allow-Origin": "*" };
    await tab.route("https://capture.invalid/a/page.txt", (route) => route.fulfill({ body: html, headers }));
    if (mode === "live") {
      await tab.addInitScript((html) => {
        if (window !== top) return void (window.desk = {});
        addEventListener("message", ({ source, data }) => {
          if (data.type === "desk:asset") source.postMessage({ ...data, blob: new Blob([html]) }, "*");
        });
      }, html);
    }
    await tab.goto("about:blank");
    const card = await cardMarkup({ ...state.card, id: "changes" }, "night");
    await tab.evaluate((html) => {
      const frame = document.createElement("iframe");
      frame.sandbox = "allow-scripts";
      frame.srcdoc = html;
      document.body.append(frame);
    }, card);
    const root = tab.frameLocator("iframe");
    const frame = root.locator("iframe");
    await expect.poll(() => frame.getAttribute("srcdoc")).toContain("projections-embed");
    expect(await frame.getAttribute("data-draugh-loading")).toBe("");
    await expect.poll(() => frame.getAttribute("data-draugh-loading")).toBeNull();
    expect(await root.frameLocator("iframe").locator("p").textContent()).toBe("dark #1b1c1d");
    const picked = root.locator("#picked");
    expect(await picked.getAttribute("data-draugh-target")).toEqual(target);
    expect(await picked.evaluate((el) => [el.textContent, el.offsetLeft, el.offsetTop, el.offsetWidth])).toEqual([
      "postgres",
      10,
      20,
      30,
    ]);
  } finally {
    await browser.close();
  }
});
