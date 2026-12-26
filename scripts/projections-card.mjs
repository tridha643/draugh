import { createHash, randomUUID } from "node:crypto";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const json = (obj) => JSON.stringify(obj).replaceAll("<", "\\u003c");
const clip = (value) => (typeof value === "string" ? value.slice(0, 120) : "");

// Runs in the Card. The page from the Projections CLI stays in its own sandboxed frame inside it.
// https://github.com/githubnext/projections/blob/main/docs/contracts/embedding-bridge.md
function mount() {
  const root = document.documentElement;
  const frame = document.querySelector("iframe");
  const picked = document.querySelector("#picked");
  const path = new URL(frame.dataset.src, "https://card.invalid").pathname.replace(/^.*(?=\/a\/)/, "");
  const send = (message) =>
    frame.contentWindow.postMessage({ protocol: "projections-embed", version: 1, ...message }, "*");
  function sendTheme() {
    const css = getComputedStyle(root);
    const color = (name) => css.getPropertyValue(name).trim();
    send({
      type: "theme",
      colorMode: css.colorScheme,
      tokens: {
        "bgColor-default": color("--color-background-primary"),
        "fgColor-default": color("--color-text-primary"),
        "fgColor-muted": color("--color-text-secondary"),
        "borderColor-default": color("--color-border-secondary"),
        "fgColor-accent": color("--color-text-info"),
      },
    });
  }
  // The page answers before its renderer has drawn, so also wait until its loading cover is gone.
  function reportDrawn() {
    const check = () => {
      if (document.querySelector(".projections-loading:not([data-failed])")) return;
      observer.disconnect();
      parent.postMessage({ type: "drawn" }, "*");
    };
    const observer = new MutationObserver(check);
    observer.observe(document, { attributes: true, childList: true, subtree: true });
    check();
  }
  let hello;
  function show(html) {
    frame.srcdoc = html + "<script>(" + reportDrawn + ")()</" + "script>";
    hello = setInterval(() => send({ type: "hello" }), 200);
  }
  // The Board only pins to names that fit a selector, so end a long one with its checksum.
  function shorten(anchor) {
    if (anchor.length <= 190) return anchor;
    const checksum = [...anchor].reduce((sum, char) => Math.imul(sum ^ char.charCodeAt(0), 16777619) >>> 0, 2166136261);
    return anchor.slice(0, 150) + "~" + checksum;
  }
  // Marks can pin to the item selected in the projection, because the Board can't see into the frame.
  function pick({ anchor, label, rect }) {
    picked.hidden = !anchor || !rect;
    if (picked.hidden) return;
    picked.dataset.draughTarget = "projection:" + shorten(anchor);
    picked.textContent = label;
    const { x, y, width, height } = rect;
    picked.style.cssText = `left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
  }
  const heard = {
    ready() {
      hello = clearInterval(hello);
      sendTheme();
    },
    drawn: () => frame.removeAttribute("data-draugh-loading"),
    selection: pick,
  };
  addEventListener("message", async ({ source, data }) => {
    if (source === frame.contentWindow) heard[data.type]?.(data);
    else if (source === parent && data.type === "desk:asset" && data.path === path) show(await data.blob.text());
  });
  new MutationObserver(sendTheme).observe(document.head, { childList: true, characterData: true, subtree: true });
  // A live Card asks the Board for the page. A snapshot has no Board around it and reads the page itself.
  if (window.desk) parent.postMessage({ type: "desk:asset", path }, "*");
  else fetch(frame.dataset.src).then(async (res) => show(await res.text()));
}

function render(model) {
  return `<script type="application/json" id="projection">${json(model)}</script>
<style>
body{padding:0;display:flex;flex-direction:column;height:100vh}
main{position:relative;flex:1;min-height:0}
iframe{position:relative;width:100%;height:100%;border:0;display:block}
main p{position:absolute;inset:0;margin:auto;height:max-content;text-align:center;font-size:14px;color:var(--color-text-secondary)}
iframe[data-draugh-loading]{opacity:0}
#picked{position:absolute;overflow:hidden;color:transparent;pointer-events:none}
html[style*=crosshair] iframe{pointer-events:none}html[style*=crosshair] #picked{pointer-events:auto}
#warning{margin:0;padding:8px 12px;font-size:14px;color:var(--color-text-warning)}
</style>
${model.stale ? '<p id="warning">Refresh interrupted. Showing the last comparison.</p>' : ""}
<main><p>Loading projection…</p><iframe sandbox="allow-scripts" title="GitHub Next projection" data-draugh-loading data-src="${model.page}"></iframe><div id="picked" hidden></div></main>
<script>(${mount.toString()})();</script>`;
}

function previous(card) {
  if (!card) return;
  const open = '<script type="application/json" id="projection">';
  const index = card.content.indexOf(open);
  if (index < 0) throw Error("Choose another Card ID. This Card is not a projection.");
  const model = JSON.parse(card.content.slice(index + open.length, card.content.indexOf("</script>", index)));
  if (card.kind !== "html" || card.content !== render(model))
    throw Error("Projection Card edited locally or made by an older Draugh. Choose another Card ID.");
  return model;
}

function stale(prior, repo, id) {
  if (prior?.id === id && prior.source === hash(repo)) return { ...prior, stale: true };
}

function checkSource(prior, projection, source) {
  if (prior && (prior.id !== projection.id || (prior.source && prior.source !== source)))
    throw Error("Choose another Card ID for this projection or repository.");
}

async function refreshed(doc, { repo, draw }, prior, request, current) {
  const { projection } = doc.after;
  const source = repo ? hash(repo) : prior?.source;
  checkSource(prior, projection, source);
  const sides = [doc.before, doc.after].map(({ digest, provenance: { revision, definitionDigest } }) => [
    digest,
    definitionDigest,
    revision.commit,
  ]);
  const signature = hash(json([sides, doc.comparison.changes, source, projection.title]));
  if (signature === prior?.signature) return { ...prior, stale: false };
  const page = draw(doc);
  if (Buffer.byteLength(page) > 16 * 1024 * 1024) throw Error("Projection page exceeds the 16 MiB asset limit");
  if (!current()) return;
  // Agents look up a marked item in the comparison: its data, relationships, change and source line.
  const data = await request("/v1/assets", "POST", JSON.stringify(doc));
  // Text assets are served as downloads, so this page never runs on the Board's own origin.
  const asset = await request("/v1/assets", "POST", page, { "Content-Type": "text/plain" });
  return {
    signature,
    id: projection.id,
    title: clip(projection.title) || projection.id,
    source,
    changes: doc.comparison.changes.length,
    data: data.url,
    page: asset.url,
    stale: false,
  };
}

// These pages need more room than an HTML Card gets by default. Start right of everything else on the Board.
async function firstFrame(board, request) {
  const { cards } = await request(`/v1/board?board=${board}`, "GET");
  const x = Math.max(0, ...cards.map(({ frame }) => frame.x + frame.w + 120));
  return { x, y: cards[0]?.frame.y ?? 0, w: 1120, h: 760, heightMode: "fixed" };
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
  const prior = previous(old);
  const model = doc ? await refreshed(doc, options, prior, request, current) : stale(prior, repo, options.projection);
  if (!model) return;
  const content = render(model);
  if (content === old?.content || !current()) return;
  const saved = await request(
    path,
    "PUT",
    JSON.stringify({ kind: "html", content, ...(old ? {} : { title: model.title, frame: await firstFrame(board, request) }) }),
    { "Idempotency-Key": randomUUID(), ...(old ? { "If-Match": old.baseVersion } : { "If-None-Match": "*" }) },
  );
  console.log(`${board}/${card} revision ${saved.rev} · ${model.stale ? "stale" : model.changes + " changes"}`);
}
