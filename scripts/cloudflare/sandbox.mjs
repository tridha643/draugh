// Lightweight Cloudflare Worker /s/:id card sandbox renderer, render-token codec, and /p/:id permalink helper.

import { createHmac, timingSafeEqual } from "node:crypto";
import { HTML_KIT_CSS } from "../../src/adapters/card-render/surface-kit.ts";
import { kitAssets } from "../../src/adapters/card-render/kit-assets.ts";
import { paletteCss } from "../../src/adapters/card-render/palette-tokens.ts";
import { renderShaderCard } from "../../src/adapters/card-render/shader-card.ts";
import { TRACE_CARD_CSS, renderTraceCard } from "../../src/adapters/card-render/trace-card.ts";
import { bridgeJs, paletteSwitchJs } from "../../src/adapters/http/sandbox-bridge.ts";
import { permalinkCsp, permalinkHtml } from "../../src/adapters/http/permalink.ts";
import { PALETTES } from "./board-storage.mjs";

const CDN_ALLOWLIST = [
  "https://cdnjs.cloudflare.com",
  "https://esm.sh",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
];

const CARD_FONT_LINK =
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600&amp;display=swap">';
const RENDER_TOKEN_TTL_SEC = 1800;

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function hmacSign(secret, payload) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createRenderTokenCodec(secret) {
  const key = String(secret || "draugh-ephemeral-render-key");
  return {
    sign(boardId, cardId, nowSec = Math.floor(Date.now() / 1000)) {
      const exp = nowSec + RENDER_TOKEN_TTL_SEC;
      return `${exp}.${hmacSign(key, `${boardId}:${cardId}:${exp}`)}`;
    },
    verify(token, boardId, cardId, nowSec = Math.floor(Date.now() / 1000)) {
      if (typeof token !== "string") return false;
      const dot = token.indexOf(".");
      if (dot <= 0) return false;
      const exp = Number(token.slice(0, dot));
      if (!Number.isFinite(exp) || exp < nowSec) return false;
      const a = Buffer.from(token.slice(dot + 1));
      const b = Buffer.from(hmacSign(key, `${boardId}:${cardId}:${exp}`));
      return a.length === b.length && timingSafeEqual(a, b);
    },
  };
}

export function sandboxCsp(mainOrigin) {
  const cdns = CDN_ALLOWLIST.join(" ");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${cdns}`,
    `style-src 'unsafe-inline' ${cdns}`,
    `font-src data: ${cdns}`,
    `img-src https: data: blob: ${mainOrigin}`,
    `media-src https: blob: ${mainOrigin}`,
    `frame-ancestors 'self' ${mainOrigin}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

const RICH_CSS = `
html,body{margin:0;padding:0;background:var(--desk-ground);color:var(--desk-ink);font:400 14px/1.6 "Instrument Sans",system-ui,sans-serif}
.desk-doc{box-sizing:border-box;padding:20px 24px 26px;max-width:100%;overflow-wrap:anywhere}
.desk-doc h1,.desk-doc h2,.desk-doc h3,.desk-doc h4{margin:1.1em 0 .45em;line-height:1.25;font-weight:600;color:var(--desk-ink)}
.desk-doc h1:first-child,.desk-doc h2:first-child,.desk-doc h3:first-child{margin-top:0}
.desk-doc h1{font-size:21px}.desk-doc h2{font-size:17px}.desk-doc h3{font-size:15px}
.desk-doc p{margin:.55em 0;color:var(--desk-ink)}.desk-doc ul{margin:.5em 0;padding-left:22px}
.desk-doc li{margin:.25em 0}.desk-doc blockquote{margin:.75em 0;padding:4px 12px;border-left:3px solid var(--desk-accent);color:var(--desk-soft)}
.desk-doc code{font:400 12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--desk-surface);border:1px solid var(--desk-rule);border-radius:4px;padding:1px 5px}
.desk-doc pre{margin:.75em 0;padding:12px 14px;overflow:auto;border-radius:8px;background:var(--desk-surface);border:1px solid var(--desk-rule)}
.desk-doc pre code{border:none;padding:0;background:transparent;display:block;white-space:pre}
.desk-doc a{color:var(--desk-accent)}.desk-doc hr{border:none;border-top:1px solid var(--desk-rule);margin:14px 0}
.desk-diff{margin:0;padding:12px 0;font:400 12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;overflow:auto}
.desk-diff__line{padding:0 16px;white-space:pre;min-height:19px}
.desk-diff__add{background:rgba(34,197,94,.16);color:var(--desk-ink)}
.desk-diff__del{background:rgba(244,63,94,.16);color:var(--desk-ink)}
.desk-diff__hunk{background:var(--desk-surface);color:var(--desk-accent);font-weight:500;padding-top:3px;padding-bottom:3px}
.desk-diff__meta{color:var(--desk-soft)}
`;

function renderInlineMarkdown(line) {
  return escapeHtml(line)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function renderMarkdownBlock(trimmed) {
  const h = /^(#{1,4})\s+(.+)$/.exec(trimmed);
  if (h) return `<h${h[1].length}>${renderInlineMarkdown(h[2])}</h${h[1].length}>`;
  if (/^---+$/.test(trimmed)) return "<hr>";
  if (trimmed.startsWith("> ")) return `<blockquote>${renderInlineMarkdown(trimmed.slice(2))}</blockquote>`;
  return `<p>${renderInlineMarkdown(trimmed)}</p>`;
}

function flushMdList(state) {
  if (state.list.length === 0) return;
  state.out.push(`<ul>${state.list.join("")}</ul>`);
  state.list = [];
}

function stepMdLine(state, line) {
  if (line.startsWith("```")) {
    flushMdList(state);
    if (state.code !== null) {
      state.out.push(`<pre><code>${escapeHtml(state.code.join("\n"))}</code></pre>`);
      state.code = null;
    } else state.code = [];
    return;
  }
  if (state.code !== null) {
    state.code.push(line);
    return;
  }
  const trimmed = line.trim();
  if (!trimmed) return flushMdList(state);
  if (/^[-*]\s+/.test(trimmed)) {
    state.list.push(`<li>${renderInlineMarkdown(trimmed.replace(/^[-*]\s+/, ""))}</li>`);
    return;
  }
  flushMdList(state);
  state.out.push(renderMarkdownBlock(trimmed));
}

function renderMarkdownLite(source) {
  const state = { out: [], code: null, list: [] };
  for (const line of String(source ?? "").replace(/\r\n/g, "\n").split("\n")) stepMdLine(state, line);
  if (state.code !== null) state.out.push(`<pre><code>${escapeHtml(state.code.join("\n"))}</code></pre>`);
  flushMdList(state);
  return `<article class="desk-doc">${state.out.join("\n")}</article>`;
}

function diffLineClass(line) {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) return " desk-diff__meta";
  if (line.startsWith("@@")) return " desk-diff__hunk";
  if (line.startsWith("+")) return " desk-diff__add";
  if (line.startsWith("-")) return " desk-diff__del";
  return "";
}

function renderDiffLite(source) {
  const rows = String(source ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => `<div class="desk-diff__line${diffLineClass(line)}">${escapeHtml(line || " ")}</div>`);
  return `<div class="desk-diff">${rows.join("")}</div>`;
}

function renderPreCard(content, kind) {
  let text = String(content ?? "");
  if (kind === "json") {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // keep raw text when invalid JSON
    }
  }
  return `<div class="desk-doc"><pre><code>${escapeHtml(text)}</code></pre></div>`;
}

function bridgeScript(cardId, mainOrigin) {
  // why: the shared bridge sends link clicks to its parent, which nothing answers on a permalink or a page opened alone.
  return `<script>if (parent !== window && window.name !== "permalink") ${bridgeJs(cardId, mainOrigin)}</script><script>${paletteSwitchJs(mainOrigin)}</script><script>(() => {
  const CARD_ID = ${JSON.stringify(cardId)};
  const PARENT = ${JSON.stringify(mainOrigin)};
  const post = (msg) => { try { window.parent.postMessage(msg, PARENT); } catch {} };
  const measure = () => {
    const h = Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
    if (h > 0) post({ type: "desk:size", cardId: CARD_ID, height: h });
  };
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
  if (ro && document.body) ro.observe(document.body);
  window.addEventListener("load", measure);
  setTimeout(measure, 120);
  window.addEventListener("message", (e) => {
    if (e.origin !== PARENT || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "desk:palette" && typeof e.data.palette === "string") {
      document.documentElement.dataset.palette = e.data.palette;
    }
  });
})();</script>`;
}

function injectHtmlCard(raw, pal, injectHead, bridge) {
  if (!/<html[\s>]/i.test(raw)) {
    return `<!doctype html><html data-palette="${pal}"><head><meta charset="utf-8">${CARD_FONT_LINK}${injectHead}</head><body>${raw}${bridge}</body></html>`;
  }
  const withPal = raw.replace(/<html([^>]*)>/i, `<html$1 data-palette="${pal}">`);
  const withHead = /<\/head>/i.test(withPal) ? withPal.replace(/<\/head>/i, `${injectHead}</head>`) : `${injectHead}${withPal}`;
  return /<\/body>/i.test(withHead) ? withHead.replace(/<\/body>/i, () => `${bridge}</body>`) : `${withHead}${bridge}`;
}

export function renderSandboxHtml(card, palette, mainOrigin) {
  const pal = PALETTES.includes(palette) ? palette : "night";
  const palStyle = `<style id="desk-palette">${paletteCss(pal)}</style>`;
  const bridge = bridgeScript(card.id, mainOrigin);
  if (card.kind === "shader") {
    const shader = renderShaderCard(card.content);
    return `<!doctype html><html data-palette="${pal}"><head><meta charset="utf-8">${palStyle}<style>${shader.css}</style></head><body>${shader.html}${bridge}</body></html>`;
  }
  if (card.kind === "trace") {
    const traceHtml = renderTraceCard(card.content, card.title, mainOrigin);
    return `<!doctype html><html data-palette="${pal}"><head><meta charset="utf-8">${CARD_FONT_LINK}${palStyle}<style>${HTML_KIT_CSS}${TRACE_CARD_CSS}</style></head><body>${traceHtml}${bridge}</body></html>`;
  }
  if (card.kind === "html") {
    const kit = kitAssets(card.kits ?? []);
    return injectHtmlCard(String(card.content ?? ""), pal, `${palStyle}<style>${HTML_KIT_CSS}${kit.css}</style>${kit.head}`, bridge);
  }
  const bodyHtml = card.kind === "md" ? renderMarkdownLite(card.content) : card.kind === "diff" ? renderDiffLite(card.content) : renderPreCard(card.content, card.kind);
  return `<!doctype html><html data-palette="${pal}"><head><meta charset="utf-8">${CARD_FONT_LINK}${palStyle}<style>${HTML_KIT_CSS}${RICH_CSS}</style></head><body>${bodyHtml}${bridge}</body></html>`;
}

export function renderCardPermalink({ card, boardId, origin, renderToken }) {
  const boardQuery = boardId === "main" ? "" : `?board=${encodeURIComponent(boardId)}`;
  return {
    html: permalinkHtml({ id: card.id, title: card.title, kind: card.kind, publicBase: origin, sandboxOrigin: origin, boardQuery, renderToken }),
    csp: permalinkCsp(origin),
  };
}
