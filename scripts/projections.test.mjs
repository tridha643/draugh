import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { mount, publish } from "./projections-card.mjs";
import { projections } from "./projections-runner.mjs";

const opts = {
  url: "http://127.0.0.1:1",
  board: "demo",
  card: "changes",
  repo: "/repo",
  projection: "workspace-dependencies",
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

function board(token = "test") {
  vi.stubEnv("DRAUGH_TOKEN", token);
  vi.stubEnv("DRAUGH_EXE_DEV_TOKEN", token && "exe");
  const state = { writes: [], uploads: 0 };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, { method, headers, body, redirect }) => {
    expect(headers.Authorization).toBe(token ? "Bearer " + token : undefined);
    expect(headers["X-Exedev-Authorization"]).toBe(token ? "Bearer exe" : undefined);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(redirect).toBe("error");
    if (method === "POST") {
      expect(url).toBe(opts.url + "/v1/assets");
      state.uploads++;
      return Response.json({ url: "/a/doc.json" });
    }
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

test("refreshes one Card, preserving props, avoiding duplicate writes and treating labels as data", async () => {
  const state = board();
  const doc = comparison("</script><script>alert(1)</script>");
  await publish(opts, doc);
  expect(state.card.content).not.toContain("<script>alert(1)");
  expect(state.card.content).toContain("workspace-dependencies:after:entities:package:postgres");
  expect(state.card.content).toContain("/a/doc.json");
  state.card.content = state.card.content.replace('"values":{}', '"values":{"spread":67}');
  doc.after.provenance.execution.at = "a later date";
  await publish(opts, doc);
  expect(state.uploads).toBe(1);
  expect(state.writes).toHaveLength(1);
  await publish(opts, comparison());
  expect(state.card.content).toContain('"spread":67');
  expect(state.writes[1]).not.toHaveProperty("frame");
  await publish(opts, null);
  expect(state.card.content).toContain('"stale":true');
  await publish(opts, comparison());
  expect(state.card.content).toContain('"stale":false');
  expect(state.uploads).toBe(2);
  state.card.content += "<footer>My edit</footer>";
  await expect(publish(opts, doc)).rejects.toThrow("edited locally");
  expect(state.writes).toHaveLength(4);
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
  expect(state.card.content).toContain("postgres");
});

test("resolves relationship names and keeps their targets distinct from entity targets", async () => {
  const state = board();
  const doc = comparison();
  doc.after.extraction.entities.push({ id: "workspace-root", label: "draugh" });
  doc.after.extraction.relationships.push({
    id: "dep",
    kind: "dependencies",
    from: "workspace-root",
    to: "package:postgres",
    label: "3.4.7",
    data: { version: "3.4.7" },
  });
  doc.comparison.changes.push({ collection: "relationships", status: "added", before: [], after: ["dep"] });
  await publish(opts, doc);
  expect(state.card.content).toContain("draugh → postgres");
  expect(state.card.content).toContain("workspace-dependencies:after:relationships:dep");
  await publish({ ...opts, projection: "another" }, null);
  expect(state.writes).toHaveLength(1);
  await expect(publish({ ...opts, repo: "/other" }, doc)).rejects.toThrow("another Card ID");
});

test("rejects unsupported saved formats and insecure remote origins before sending anything", async (t) => {
  const state = board();
  const dir = mkdtempSync(join(tmpdir(), "draugh-projections-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.json");
  const args = ["--board", "demo", "--card", "changes", "--file", file];
  writeFileSync(file, JSON.stringify({ ...comparison(), version: 4 }));
  await expect(projections(args)).rejects.toThrow("version 0");
  await expect(projections([...args, "--url", "http://remote.invalid"])).rejects.toThrow("loopback or HTTPS");
  expect(state.uploads).toBe(0);
});

function data(card, id = "projection") {
  const tag = `<script type="application/json" id="${id}">`;
  return JSON.parse(card.content.split(tag)[1].split("</script>")[0]);
}

test("publishes usable control defaults, keeps the original label and only sets a title on creation", async () => {
  const state = board("");
  const doc = comparison("<unsafe>");
  doc.after.provenance.revision = { kind: "working-tree" };
  doc.before.provenance.revision = { ref: "before-long-ref" };
  await publish(opts, doc);
  expect(data(state.card, "draugh-props")).toEqual({
    controls: [
      { key: "spread", type: "range", label: "Spread", min: 30, max: 90, step: 1, default: 48 },
      { key: "arc", type: "range", label: "Arc", min: -40, max: 40, step: 1, default: 26 },
      { key: "curve", type: "range", label: "Curve", min: 0, max: 100, step: 1, default: 55 },
      { key: "versions", type: "toggle", label: "Versions", default: true },
      { key: "only", type: "toggle", label: "Changes only", default: false },
      { key: "side", type: "select", label: "Side", options: ["after", "before"], default: "after" },
    ],
    values: {},
  });
  expect(state.card.title).toBe("Dependencies");
  expect(data(state.card)).toMatchObject({
    before: { ref: "before-lon", root: "Workspace" },
    after: { ref: "working tree", rows: [{ label: "<unsafe>", version: "", link: false }] },
  });
  await publish(opts, comparison());
  expect(state.writes[1]).not.toHaveProperty("title");
  expect(data(state.card).after.ref).toBe("b");
});

test("shows direct dependencies and all changes first, resolving unknown endpoints to their ids", async () => {
  const state = board();
  const doc = comparison();
  const { entities, relationships } = doc.after.extraction;
  entities.unshift({ id: "workspace-root", label: "Root" }, { id: "core" }, { id: "dev" }, { id: "transitive" });
  relationships.push(
    { id: "direct", from: "workspace-root", to: "core", kind: "dependencies" },
    { id: "dev", from: "workspace-root", to: "dev", kind: "devDependencies" },
    { id: "transitive", from: "core", to: "transitive", kind: "dependencies" },
    { id: "renamed", from: "old", to: "new", kind: "renamed" },
  );
  doc.comparison.changes.push({ collection: "relationships", status: "changed", before: [], after: ["renamed"] });
  await publish(opts, doc);
  expect(data(state.card).after).toMatchObject({
    root: "Root",
    count: 3,
    rows: [
      { status: "added", label: "postgres", link: false },
      { status: "changed", label: "old → new", link: true },
      { label: "core", link: false },
    ],
  });
});

test("keeps generic entities, hashes unsafe or oversized targets and limits the displayed rows", async () => {
  const state = board();
  const doc = comparison();
  doc.after.projection = { id: "symbols" };
  doc.after.extraction.entities.push(
    { id: "x".repeat(200) },
    { id: "line\nbreak" },
    ...Array.from({ length: 180 }, (_, i) => ({ id: "module" + i })),
  );
  doc.after.extraction.relationships.push({ id: "ref", from: "module0", to: "module1" });
  await publish({ ...opts, repo: undefined }, doc);
  const { after, title } = data(state.card);
  expect(title).toBe("symbols");
  expect(after.root).toBe("symbols");
  expect(after.count).toBe(183);
  expect(after.rows).toHaveLength(180);
  expect(after.rows[1].label).toBe("x".repeat(120));
  for (const row of after.rows.slice(1, 3)) expect(row.target).toMatch(/^projection:[a-f0-9]{64}$/);
  expect(after.rows[1].target).not.toBe(after.rows[2].target);
  const page = graphPage(state.card);
  page.draw({ side: "after", only: true });
  expect(page.summary.textContent).toBe("after · 1 changes · 3 more in the source JSON");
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

test("accepts a comparison at the 16 MiB byte limit and rejects an extra byte before upload", async () => {
  const state = board();
  const doc = { ...comparison(), text: "" };
  doc.text = "x".repeat(16 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(doc)));
  await publish(opts, doc);
  doc.after.digest = "c";
  doc.text = "é" + doc.text.slice(1);
  await expect(publish(opts, doc)).rejects.toThrow("16 MiB");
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

// Exercise the same mount function that the Card runs in its sandbox.
function graphPage(card) {
  function svg(tag) {
    return {
      tag,
      attrs: {},
      children: [],
      setAttribute(key, value) {
        this.attrs[key] = String(value);
      },
      append(node) {
        this.children.push(node);
      },
      replaceChildren() {
        this.children = [];
      },
    };
  }
  const graph = svg("svg");
  const page = { graph, name: {}, refs: {}, summary: {}, warning: {} };
  const events = new EventTarget();
  vi.stubGlobal("document", {
    getElementById: (id) => ({ textContent: JSON.stringify(data(card, id)) }),
    querySelector: (selector) => page[selector.slice(1)],
    createElementNS(namespace, tag) {
      expect(namespace).toBe("http://www.w3.org/2000/svg");
      return svg(tag);
    },
  });
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  mount();
  const { controls, values } = data(card, "draugh-props");
  const defaults = Object.fromEntries(controls.map((control) => [control.key, control.default]));
  return {
    ...page,
    draw(props) {
      events.dispatchEvent(new CustomEvent("draugh:props", { detail: { ...defaults, ...values, ...props } }));
    },
  };
}

test("redraws labeled SVG geometry with the selected spread, arc, curve, side and filters", async () => {
  const state = board();
  const doc = comparison("u".repeat(24));
  doc.after.extraction.entities[0].data = { version: "123456789012345" };
  doc.after.extraction.entities.push({ id: "workspace-root", label: "my-project" }, { id: "shared" });
  doc.after.extraction.relationships.push(
    { id: "core", kind: "dependencies", from: "workspace-root", to: "shared" },
    { id: "link", kind: "dependencies", from: "workspace-root", to: "lib" },
  );
  doc.comparison.changes.push({ collection: "relationships", status: "changed", before: [], after: ["link"] });
  await publish(opts, doc);
  const page = graphPage(state.card);
  const { graph } = page;
  expect(page.name.textContent).toBe("Dependencies");
  expect(page.refs.textContent).toBe("a → b");
  expect(page.warning.hidden).toBe(true);
  page.draw({ spread: 60, arc: 20, curve: 50 });
  expect(page.summary.textContent).toBe("after · 2 changes");
  expect(graph.attrs.viewBox).toBe("0 0 660 200");
  const [root, name, added, changed, same] = graph.children;
  expect(root).toMatchObject({ tag: "rect", attrs: { class: "root", y: "82" } });
  expect(name).toMatchObject({ tag: "text", attrs: { y: "105" }, textContent: "my-project" });
  const target = "workspace-dependencies:after:entities:package:postgres";
  expect(added).toMatchObject({
    tag: "g",
    attrs: { class: "added", "data-draugh-target": target },
    children: [
      { tag: "title", textContent: "u".repeat(24) + " · " + target },
      { tag: "path", attrs: { d: "M148 100 C207 100 207 40 266 40" } },
      { tag: "rect", attrs: { x: "266", y: "26" } },
      { tag: "text", attrs: { x: "276", y: "45" }, textContent: "+ " + "u".repeat(23) + "…" },
      { tag: "text", attrs: { x: "589", y: "44", class: "version" }, textContent: "12345678901234" },
    ],
  });
  expect(changed.children[2].attrs.x).toBe("296");
  expect(changed.children[3].textContent).toBe("Δ ↗ my-project → lib");
  expect(same.attrs.class).toBe("same");
  expect(same.children[3].textContent).toBe("shared");
  page.draw({ versions: false, only: true });
  expect(graph.children).toHaveLength(4);
  expect(graph.children[2].children).toHaveLength(4);
  expect(graph.children[2].children[3].textContent).toBe("+ " + "u".repeat(24));
  page.draw({ side: "before" });
  expect(graph.children).toMatchObject([
    { tag: "text", textContent: "Nothing to show on this side", attrs: { y: "62" } },
  ]);
  expect(graph.attrs.viewBox).toBe("0 0 660 124");
});

test("shows removals on the before side and only truncates labels beyond the available width", async () => {
  const state = board();
  const doc = comparison();
  const ids = ["a".repeat(36), "b".repeat(37)];
  doc.before.extraction.entities = ids.map((id) => ({ id }));
  doc.comparison.changes.push({ collection: "entities", status: "removed", before: ids, after: [] });
  await publish(opts, doc);
  await publish(opts, null);
  const page = graphPage(state.card);
  expect(page.warning.hidden).toBe(false);
  page.draw({ side: "before" });
  expect(page.graph.children.slice(2).map((g) => g.children[3].textContent)).toEqual([
    "− " + ids[0],
    "− " + "b".repeat(36) + "…",
  ]);
});
