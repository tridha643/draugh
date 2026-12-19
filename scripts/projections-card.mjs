import { createHash, randomUUID } from "node:crypto";

const controls = [
  { key: "spread", type: "range", label: "Spread", min: 30, max: 90, step: 1, default: 48 },
  { key: "arc", type: "range", label: "Arc", min: -40, max: 40, step: 1, default: 26 },
  { key: "curve", type: "range", label: "Curve", min: 0, max: 100, step: 1, default: 55 },
  { key: "versions", type: "toggle", label: "Versions", default: true },
  { key: "only", type: "toggle", label: "Changes only", default: false },
  { key: "side", type: "select", label: "Side", options: ["after", "before"], default: "after" },
];

const hash = (s) => createHash("sha256").update(s).digest("hex");
const json = (obj) => JSON.stringify(obj).replaceAll("<", "\\u003c");
const clip = (value) => (typeof value === "string" ? value.slice(0, 120) : "");

function projectionRow(target, item, collection, names, status) {
  const label =
    collection === "entities"
      ? names.get(item.id)
      : (names.get(item.from) || item.from) + " → " + (names.get(item.to) || item.to);
  return {
    target: /^[^\p{Cc}]{1,190}$/u.test(target) ? target : "projection:" + hash(target),
    label: clip(label),
    version: clip(item.data?.version),
    status,
    link: collection === "relationships",
  };
}
function projectionRows(doc, side, root, deps) {
  const {
    projection,
    extraction: { entities, relationships },
  } = doc[side];
  const changes = new Map(
    doc.comparison.changes.flatMap((change) => change[side].map((id) => [change.collection + ":" + id, change.status])),
  );

  const names = new Map(entities.map((e) => [e.id, e.label || e.id]));
  const direct = new Set(
    relationships.filter((r) => r.from === root?.id && r.kind === "dependencies").map((r) => r.to),
  );
  const rows = [];
  for (const collection of ["entities", "relationships"]) {
    for (const item of doc[side].extraction[collection]) {
      const key = collection + ":" + item.id;
      const status = changes.get(key);
      if (!status && !(collection === "entities" && (!deps || direct.has(item.id)))) continue;
      rows.push(projectionRow([projection.id, side, key].join(":"), item, collection, names, status));
    }
  }
  rows.sort((a, b) => Number(!!b.status) - Number(!!a.status));
  return rows;
}

function summarize(doc, side) {
  const { provenance, digest, extraction, projection } = doc[side];
  const { entities } = extraction;
  const deps = projection.id === "workspace-dependencies";
  const root = entities.find((item) => item.id === "workspace-root");
  const rows = projectionRows(doc, side, root, deps);
  const { revision, definitionDigest, execution } = provenance;
  return {
    digest,
    definitionDigest,
    commit: revision.commit,
    tree: execution.tree,
    ref: revision.kind === "working-tree" ? "working tree" : clip(revision.commit || revision.ref).slice(0, 10),
    root: deps ? clip(root?.label) || "Workspace" : projection.id,
    count: rows.length,
    rows: rows.slice(0, 180),
  };
}

// Only this fixed renderer goes into the sandbox. Repository strings reach the DOM as text.
export function mount() {
  const view = JSON.parse(document.getElementById("projection").textContent);
  const graph = document.querySelector("#graph");
  document.querySelector("#name").textContent = view.title;
  document.querySelector("#refs").textContent = view.before.ref + " → " + view.after.ref;
  document.querySelector("#warning").hidden = !view.stale;
  function node(tag, attrs, parent) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, val] of Object.entries(attrs)) el.setAttribute(key, val);
    parent.append(el);
    return el;
  }
  function caption(row, versions) {
    const label = (row.link ? "↗ " : "") + row.label;
    const end = versions && row.version ? 23 : 36;
    const prefix = row.status === "added" ? "+ " : row.status === "removed" ? "− " : row.status ? "Δ " : "";
    return prefix + (label.length > end ? label.slice(0, end) + "…" : label);
  }
  addEventListener("draugh:props", ({ detail: p }) => {
    const data = view[p.side];
    const rows = data.rows.filter((row) => !p.only || row.status);
    const height = Math.max(124, rows.length * p.spread + 20);
    const center = height / 2;
    const omitted = data.count - data.rows.length;
    document.querySelector("#summary").textContent =
      p.side + " · " + view.changes + " changes" + (omitted ? " · " + omitted + " more in the source JSON" : "");
    graph.replaceChildren();
    graph.setAttribute("viewBox", "0 0 660 " + height);
    if (!rows.length) {
      node("text", { x: 330, y: center, "text-anchor": "middle" }, graph).textContent = "Nothing to show on this side";
      return;
    }
    node("rect", { x: 4, y: center - 18, width: 144, height: 36, rx: 8, class: "root" }, graph);
    node("text", { x: 76, y: center + 5, "text-anchor": "middle" }, graph).textContent = data.root.slice(0, 17);
    rows.forEach((row, i) => {
      const u = i - (rows.length - 1) / 2;
      const y = center + u * p.spread;
      const x = 276 + p.arc * Math.cos((2 * Math.PI * u) / rows.length);
      const bend = 148 + ((x - 148) * p.curve) / 100;
      const group = node("g", { "data-draugh-target": row.target, class: row.status || "same" }, graph);
      node("title", {}, group).textContent = row.label + " · " + row.target;
      node(
        "path",
        { d: "M148 " + center + " C" + bend + " " + center + " " + bend + " " + y + " " + x + " " + y },
        group,
      );
      node("rect", { x, y: y - 14, width: 334, height: 28, rx: 6 }, group);
      node("text", { x: x + 10, y: y + 5 }, group).textContent = caption(row, p.versions);
      if (p.versions)
        node("text", { x: x + 323, y: y + 4, class: "version", "text-anchor": "end" }, group).textContent =
          row.version.slice(0, 14);
    });
  });
}

function render(model, values) {
  return `<script type="application/json" id="draugh-props">${json({ controls, values })}</script>
<script type="application/json" id="projection">${json(model)}</script>
<style>
header,footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
header{font-size:16px;font-weight:500}footer,code{font-size:12px;color:var(--color-text-secondary)}
#warning{color:var(--color-text-warning)}#scroll{max-height:590px;overflow:auto;margin:8px 0}
#graph{display:block;width:100%;font-size:14px;color:var(--color-text-primary)}
#graph rect{fill:var(--color-background-secondary);stroke:var(--color-border-secondary)}
#graph path{fill:none;stroke:currentColor;opacity:.36}#graph text{fill:currentColor;pointer-events:none}
#graph .version{font:12px var(--font-mono)}#graph g{color:var(--color-text-info)}
#graph .same{color:var(--color-text-primary)}#graph .added{color:var(--color-text-success)}
#graph .removed{color:var(--color-text-danger)}
#graph g:not(.same) rect,#graph g:hover rect{stroke:currentColor}
#graph g:hover path{opacity:1;stroke-width:2}
</style>
<header><span id="name"></span><code id="refs"></code></header>
<p id="warning" hidden>Refresh interrupted. Showing the last comparison.</p>
<div id="scroll"><svg id="graph" role="img" aria-label="Projection graph"></svg></div>
<footer><span id="summary"></span>GitHub Next Projections</footer>
<script>(${mount.toString()})();</script>`;
}

function previous(card) {
  if (!card) return { values: {} };
  const read = (id) => {
    const open = '<script type="application/json" id="' + id + '">';
    const index = card.content.indexOf(open);
    if (index < 0) throw Error("Choose another Card ID. This Card is not a projection.");
    return JSON.parse(card.content.slice(index + open.length, card.content.indexOf("</script>", index)));
  };
  const model = read("projection");
  const { values } = read("draugh-props");
  if (card.kind !== "html" || card.content !== render(model, values))
    throw Error("Projection Card edited locally. Choose another Card ID to preserve the edits.");
  return { model, values };
}

function stale(prior, repo, id) {
  if (prior?.id === id && prior.source === hash(repo)) return { ...prior, stale: true };
}

function checkSource(prior, projection, source) {
  if (prior && (prior.id !== projection.id || (prior.source && prior.source !== source)))
    throw Error("Choose another Card ID for this projection or repository.");
}

async function refreshed(doc, repo, prior, request, current) {
  const projection = doc.after.projection;
  const source = repo ? hash(repo) : prior?.source;
  checkSource(prior, projection, source);
  const before = summarize(doc, "before"),
    after = summarize(doc, "after");
  const signature = hash(json([before, after, doc.comparison.changes, source, projection.title]));
  if (signature === prior?.signature) return { ...prior, stale: false };
  const body = JSON.stringify(doc);
  if (Buffer.byteLength(body) > 16 * 1024 * 1024) throw Error("Comparison exceeds the 16 MiB asset limit");
  if (!current()) return;
  const asset = await request("/v1/assets", "POST", body);
  return {
    signature,
    id: projection.id,
    title: clip(projection.title) || projection.id,
    source,
    before,
    after,
    changes: doc.comparison.changes.length,
    asset: asset.url,
    stale: false,
  };
}

export async function publish(options, doc, current = () => true) {
  const { url, board, card, repo } = options;
  const path = `/v1/cards/${card}?board=${board}`;
  async function request(route, method, body, headers = {}) {
    const token = process.env.DRAUGH_TOKEN;
    const exeDevToken = process.env.DRAUGH_EXE_DEV_TOKEN;
    const res = await fetch(url + route, {
      method,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(exeDevToken ? { "X-Exedev-Authorization": "Bearer " + exeDevToken } : {}),
        ...headers,
      },
    });
    if (method === "GET" && res.status === 404) return;
    if (!res.ok) {
      const error = Error(`Draugh ${method} ${route} returned ${res.status}: ${(await res.text()).slice(0, 240)}`);
      error.status = res.status;
      throw error;
    }
    return res.json();
  }
  const old = await request(path + "&raw=1", "GET");
  const { model: prior, values } = previous(old);
  const model = doc ? await refreshed(doc, repo, prior, request, current) : stale(prior, repo, options.projection);
  if (!model) return;
  const content = render(model, values);
  if (content === old?.content || !current()) return;
  const saved = await request(
    path,
    "PUT",
    JSON.stringify({ kind: "html", content, ...(!old ? { title: model.title } : {}) }),
    { "Idempotency-Key": randomUUID(), ...(old ? { "If-Match": old.baseVersion } : { "If-None-Match": "*" }) },
  );
  console.log(`${board}/${card} revision ${saved.rev} · ${model.stale ? "stale" : model.changes + " changes"}`);
}
