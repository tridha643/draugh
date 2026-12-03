import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { PALETTES, parseCardId, type CardId, type CardKind, type Palette } from "../../domain/board.ts";
import { DEFAULT_BOARD_ID, parseBoardId, type BoardId } from "../../domain/workspace.ts";
import { isTailnetOrLoopbackIp } from "../../domain/env.ts";
import { escapeHtml } from "../../domain/views.ts";
import { CARD_FONT_LINK, RICH_CARD_CSS, renderDiffCard, renderMarkdownCard } from "./rich-card.ts";

/** Script and style CDNs an `/s/:id` card may load from; everything else is blocked by CSP. */
export const CDN_ALLOWLIST = [
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://esm.sh",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
] as const;

/**
 * Opaque-origin iframe policy: inline + allowlisted scripts, no network reads (`connect-src 'none'`),
 * Draugh's main origin for `/a/:id` images and media, and nested http(s) frames for web embed cards.
 */
export const sandboxCsp = (mainOrigin: string): string =>
  [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${CDN_ALLOWLIST.join(" ")}`,
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    `img-src ${mainOrigin} data: blob:`,
    `media-src ${mainOrigin} data: blob:`,
    "connect-src 'none'",
    "frame-src https: http:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

/** Raw color tokens, identical to `tokens.colors` in `rules/tri-site.rules.json`. */
export const PALETTE_TOKENS = {
  "--void": "#09090b",
  "--void-surface": "#111114",
  "--void-rule": "#232329",
  "--night": "#101028",
  "--screen": "#0a0a1e",
  "--ink": "#f2f2f2",
  "--soft": "#adb0d0",
  "--faint": "#7275a0",
  "--rule": "#2a2c57",
  "--blue": "#2f3cff",
  "--blue-soft": "#98a0ff",
  "--mark-human": "#f43f5e",
  "--mark-human-light": "#d62839",
  "--ground-light": "#ffffff",
  "--surface-light": "#f6f6f7",
  "--ink-light": "#111113",
  "--rule-light": "#e5e5ea",
  "--ground-peach": "#faf2e9",
  "--surface-peach": "#fff9f2",
  "--ink-peach": "#1f1915",
  "--soft-peach": "#64574d",
  "--faint-peach": "#9b8c80",
  "--rule-peach": "#e8dacb",
  "--blue-soft-peach": "#4f5bff",
} as const;

interface PaletteRoles {
  readonly scheme: "light" | "dark";
  readonly ground: string;
  readonly surface: string;
  readonly ink: string;
  readonly soft: string;
  readonly rule: string;
  readonly accent: string;
  readonly mark: string;
}

/** Semantic `--desk-*` aliases per surface palette, each pointing at a raw token. */
const PALETTE_ROLES = {
  light: {
    scheme: "light",
    ground: "--ground-light",
    surface: "--surface-light",
    ink: "--ink-light",
    soft: "--faint",
    rule: "--rule-light",
    accent: "--blue",
    mark: "--mark-human-light",
  },
  peach: {
    scheme: "light",
    ground: "--ground-peach",
    surface: "--surface-peach",
    ink: "--ink-peach",
    soft: "--soft-peach",
    rule: "--rule-peach",
    accent: "--blue",
    mark: "--mark-human-light",
  },
  black: {
    scheme: "dark",
    ground: "--void",
    surface: "--void-surface",
    ink: "--ink",
    soft: "--soft",
    rule: "--void-rule",
    accent: "--blue-soft",
    mark: "--mark-human",
  },
  night: {
    scheme: "dark",
    ground: "--night",
    surface: "--screen",
    ink: "--ink",
    soft: "--soft",
    rule: "--rule",
    accent: "--blue-soft",
    mark: "--mark-human",
  },
} satisfies Record<Palette, PaletteRoles>;

/**
 * T3 Code's `html_render` theme variables, pointed at the active Draugh roles so a snippet
 * pasted from T3 Code renders natively in Light, Cream Peach, Black, and Night.
 */
const T3_THEME_ALIASES = {
  "--background": "var(--desk-ground)",
  "--foreground": "var(--desk-ink)",
  "--card": "var(--desk-surface)",
  "--card-foreground": "var(--desk-ink)",
  "--popover": "var(--desk-surface)",
  "--popover-foreground": "var(--desk-ink)",
  "--secondary": "var(--desk-surface)",
  "--secondary-foreground": "var(--desk-soft)",
  "--border": "var(--desk-rule)",
  "--input": "var(--desk-rule)",
  "--ring": "var(--desk-accent)",
  "--muted": "var(--desk-surface)",
  "--muted-foreground": "var(--desk-soft)",
  "--accent": "var(--desk-surface)",
  "--accent-foreground": "var(--desk-ink)",
  "--primary": "var(--desk-accent)",
  "--primary-foreground": "var(--desk-ground)",
  "--destructive": "var(--desk-mark)",
  "--destructive-foreground": "var(--desk-ground)",
  "--radius": "3px",
  "--font-sans": '"Instrument Sans", "Geist", system-ui, sans-serif',
  "--font-mono": '"IBM Plex Mono", "Geist Mono", ui-monospace, Menlo, monospace',
} as const;

export const paletteCss = (palette: Palette): string => {
  const { scheme, ...roles } = PALETTE_ROLES[palette];
  const raw = Object.entries(PALETTE_TOKENS).map(([name, value]) => `${name}:${value}`);
  const aliases = Object.entries(roles).map(([role, token]) => `--desk-${role}:var(${token})`);
  const t3 = Object.entries(T3_THEME_ALIASES).map(([name, value]) => `${name}:${value}`);
  return [
    `:root{${[...raw, ...aliases, ...t3, `color-scheme:${scheme}`].join(";")}}`,
    // `height:auto` + `flow-root` lets the body report its true content height, so auto cards shrink as well as grow.
    "html,body{margin:0;height:auto;background:var(--desk-ground);color:var(--desk-ink);overscroll-behavior:contain}body{display:flow-root}",
  ].join("\n");
};

/** Shared `<defs>` so card SVGs can use `marker-end="url(#arrow)"`. */
export const ARROW_DEFS =
  '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
  '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">' +
  '<path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs></svg>';

/** Flip window for detecting an `A -> B -> A` height 2-cycle (scrollbar reflow thrash). */
export const OSCILLATION_WINDOW_MS = 250;
/** Quiet period after the last resize before a settled re-measure. */
export const TRAILING_MEASURE_MS = 350;

/** Hairline inspect overlay: agent cobalt (`--blue`). */
const INSPECT_COLOR = "#2f3cff";
const MAX_SELECTOR_CHARS = 240;
const MAX_TAG_CHARS = 40;
const MAX_TEXT_SNIPPET_CHARS = 240;
const MAX_OUTER_HTML_CHARS = 600;
const MAX_STYLE_VALUE_CHARS = 160;
/** Layout and type properties a picked element reports from `getComputedStyle`, so agents see its live CSS. */
const PICKED_STYLE_PROPS = [
  "display",
  "position",
  "width",
  "height",
  "padding",
  "margin",
  "gap",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "color",
  "backgroundColor",
  "border",
  "borderRadius",
  "opacity",
];
/** Computed values that say nothing about the element. */
const STYLE_NOISE = ["", "none", "normal", "0px"];

/**
 * Parent bridge: oscillation-guarded height reports measured from `<body>` (never the viewport-sized
 * `<html>`, so a card can shrink), `openLink` / `copyToClipboard`, the
 * `desk:inspect` element picker that answers with `desk:element-picked`, and `desk:escape` so
 * Escape pressed inside an engaged card hands the keyboard back to the board.
 * `__CARD_ID__` is replaced with the JSON-encoded card id.
 */
const BRIDGE_TEMPLATE = `(() => {
  const cardId = __CARD_ID__;
  const post = (msg) => parent.postMessage(Object.assign({ cardId }, msg), "*");
  let last = 0, prev = 0, lastAt = 0, frozen = false, trailing = 0;
  const measure = () => {
    const body = document.body;
    if (!body) return Math.ceil(document.documentElement.scrollHeight);
    return Math.ceil(Math.max(body.scrollHeight, body.getBoundingClientRect().height));
  };
  const send = (height) => {
    if (height <= 0 || height === last) return;
    prev = last; last = height; lastAt = Date.now();
    post({ type: "desk:height", height });
  };
  const report = () => {
    const height = measure();
    const flipped = height === prev && height !== last && Date.now() - lastAt < ${OSCILLATION_WINDOW_MS};
    if (flipped) { frozen = true; send(Math.max(height, last)); return; }
    send(height);
  };
  const settle = () => { frozen = false; report(); };
  const observe = () => {
    clearTimeout(trailing);
    trailing = setTimeout(settle, ${TRAILING_MEASURE_MS});
    if (!frozen) report();
    reportAnchors();
  };
  const openLink = (href) => post({ type: "desk:open", href: String(href) });
  const copyToClipboard = (text) => post({ type: "desk:copy", text: String(text) });
  window.desk = { openLink, copyToClipboard };
  window.openLink = openLink;
  window.copyToClipboard = copyToClipboard;
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (link && /^https?:/i.test(link.href)) { event.preventDefault(); openLink(link.href); }
  });
  let inspecting = false, box = null, badge = null;
  const INLINE_TAGS = new Set(["span","strong","b","em","i","a","code","small","sub","sup","mark","abbr","br","u","s","time","kbd","samp","var","path","rect","circle","line","polygon","polyline","g","text","tspan"]);
  const ANCHOR_CANDIDATES = "section,article,main,aside,header,footer,h1,h2,h3,h4,h5,h6,p,li,pre,table,tr,blockquote,figure,details,div[id],div[class]";
  const clip = (value, max) => (value.length > max ? value.slice(0, max - 1) + "\u2026" : value);
  const normText = (el) => (el.textContent || "").replace(/\\s+/g, " ").trim();
  const classes = (el) => [...el.classList].slice(0, 2);
  const labelOf = (el) => el.tagName.toLowerCase() + classes(el).map((c) => "." + c).join("");
  const stepOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const step = tag + classes(el).map((c) => "." + CSS.escape(c)).join("");
    const siblings = el.parentElement ? [...el.parentElement.children].filter((c) => c.tagName === el.tagName) : [];
    return siblings.length > 1 ? step + ":nth-of-type(" + (siblings.indexOf(el) + 1) + ")" : step;
  };
  const selectorOf = (el) => {
    if (el === document.body) return "body";
    const steps = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      if (node.id) { steps.unshift("#" + CSS.escape(node.id)); break; }
      steps.unshift(stepOf(node));
    }
    return clip(steps.join(" > "), ${MAX_SELECTOR_CHARS});
  };
  const isPickable = (el) => el instanceof Element && !el.hasAttribute("data-desk-inspect");
  const CONTAINER_TAGS = new Set(["body","main","article"]);
  const nearestChildBlock = (container, x, y) => {
    let best = null, bestDist = Infinity;
    for (const child of container.children) {
      if (!isPickable(child)) continue;
      const r = child.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dist = dy * 2 + dx;
      if (dist < bestDist) { bestDist = dist; best = child; }
    }
    return best && bestDist <= 48 ? best : null;
  };
  const anchorTargetOf = (el, x, y) => {
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      if (!isPickable(node)) continue;
      const tag = node.tagName.toLowerCase();
      if (CONTAINER_TAGS.has(tag) && !node.id && node.children.length > 0) {
        const near = nearestChildBlock(node, x, y);
        if (near) return near;
      }
      if (node === document.body) return document.body;
      if (node.id) return node;
      if (!INLINE_TAGS.has(tag)) return node;
    }
    return document.body || null;
  };
  let watchedAnchors = [];
  let lastAnchorPayload = "";
  const findWatched = (item) => {
    let direct = null;
    try { direct = document.querySelector(item.selector); } catch {}
    const needle = item.textSnippet ? item.textSnippet.slice(0, 32) : "";
    if (direct && (!needle || item.selector.startsWith("#") || item.selector === "body" || normText(direct).includes(needle))) {
      return direct;
    }
    if (needle.length >= 6) {
      let best = null, bestLen = Infinity;
      for (const cand of document.querySelectorAll(ANCHOR_CANDIDATES)) {
        if (!isPickable(cand)) continue;
        const txt = normText(cand);
        if (txt.includes(needle) && txt.length < bestLen) { best = cand; bestLen = txt.length; }
      }
      if (best) return best;
    }
    return direct;
  };
  const reportAnchors = (force) => {
    if (watchedAnchors.length === 0) return;
    const rects = {};
    for (const item of watchedAnchors) {
      const el = findWatched(item);
      if (el) {
        const r = el.getBoundingClientRect();
        rects[item.key] = { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
      } else {
        rects[item.key] = null;
      }
    }
    const scrollTop = Math.round(window.scrollY || 0);
    const key = scrollTop + "|" + JSON.stringify(rects);
    if (!force && key === lastAnchorPayload) return;
    lastAnchorPayload = key;
    post({ type: "desk:anchor-rects", scrollTop, rects });
  };
  const overlay = (css) => {
    const el = document.createElement("div");
    el.setAttribute("data-desk-inspect", "");
    el.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;display:none;" + css;
    document.documentElement.append(el);
    return el;
  };
  const hide = () => { if (box) { box.style.display = "none"; badge.style.display = "none"; } };
  const show = (el) => {
    box = box || overlay("box-sizing:border-box;border:1px solid ${INSPECT_COLOR};background:rgba(47,60,255,0.06);border-radius:2px");
    badge = badge || overlay("font:500 10px/1 'IBM Plex Mono',ui-monospace,monospace;color:#fff;background:${INSPECT_COLOR};padding:3px 5px;border-radius:2px;white-space:nowrap");
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    badge.textContent = clip(labelOf(el), 60);
    Object.assign(badge.style, { display: "block", left: Math.max(0, r.left) + "px", top: Math.max(0, r.top - 18) + "px" });
  };
  const setInspect = (on) => {
    inspecting = on;
    document.documentElement.style.cursor = on ? "crosshair" : "";
    if (!on) hide();
  };
  const styleNoise = new Set(${JSON.stringify(STYLE_NOISE)});
  const stylesOf = (el) => {
    const computed = getComputedStyle(el);
    const styles = {};
    for (const key of ${JSON.stringify(PICKED_STYLE_PROPS)}) {
      const value = String(computed[key] || "");
      if (!styleNoise.has(value)) styles[key] = clip(value, ${MAX_STYLE_VALUE_CHARS});
    }
    return styles;
  };
  document.addEventListener("pointermove", (event) => {
    if (inspecting && isPickable(event.target)) show(event.target);
  }, true);
  document.addEventListener("click", (event) => {
    if (!inspecting) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const el = event.target;
    if (!isPickable(el)) return;
    const r = el.getBoundingClientRect();
    setInspect(false);
    post({
      type: "desk:element-picked",
      selector: selectorOf(el),
      tag: clip(el.tagName.toLowerCase(), ${MAX_TAG_CHARS}),
      textSnippet: clip((el.textContent || "").replace(/\\s+/g, " ").trim(), ${MAX_TEXT_SNIPPET_CHARS}),
      outerHtmlSnippet: clip(el.outerHTML, ${MAX_OUTER_HTML_CHARS}),
      styles: stylesOf(el),
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    });
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!inspecting) { post({ type: "desk:escape" }); return; }
    setInspect(false);
    post({ type: "desk:inspect-cancel" });
  }, true);
  const reportScroll = () => {
    const max = Math.max(0, Math.ceil(document.documentElement.scrollHeight - (window.innerHeight || 0)));
    post({ type: "desk:scroll-state", top: Math.round(window.scrollY || 0), max });
    reportAnchors(false);
  };
  addEventListener("scroll", reportScroll, { passive: true });
  addEventListener("resize", () => reportAnchors(false), { passive: true });
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== parent || !data) return;
    if (data.type === "desk:inspect") setInspect(Boolean(data.enabled));
    if (data.type === "desk:scroll" && typeof data.dy === "number" && isFinite(data.dy)) {
      if (typeof window.scrollBy === "function") window.scrollBy(0, data.dy);
      reportScroll();
    }
    if (data.type === "desk:resolve-anchor" && typeof data.requestId === "string" && typeof data.x === "number" && typeof data.y === "number") {
      const hit = document.elementFromPoint(data.x, data.y);
      const target = hit ? anchorTargetOf(hit, data.x, data.y) : (document.body || null);
      const scrollTop = Math.round(window.scrollY || 0);
      if (target) {
        const r = target.getBoundingClientRect();
        const selector = selectorOf(target);
        const textSnippet = target === document.body ? "" : clip(normText(target), 120);
        post({
          type: "desk:anchor-resolved",
          requestId: data.requestId,
          selector,
          textSnippet,
          rect: { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
          scrollTop,
        });
      } else {
        post({ type: "desk:anchor-resolved", requestId: data.requestId, selector: null, textSnippet: "", rect: null, scrollTop });
      }
    }
    if (data.type === "desk:watch-anchors" && Array.isArray(data.anchors)) {
      watchedAnchors = data.anchors
        .filter((a) => a && typeof a.key === "string" && typeof a.selector === "string" && a.selector)
        .slice(0, 128)
        .map((a) => ({ key: a.key, selector: a.selector, textSnippet: typeof a.textSnippet === "string" ? a.textSnippet : "" }));
      lastAnchorPayload = "";
      reportAnchors(true);
    }
  });
  const start = () => {
    const sizes = new ResizeObserver(observe);
    sizes.observe(document.documentElement);
    if (document.body) sizes.observe(document.body);
    addEventListener("load", observe);
    observe();
    if (document.fonts) document.fonts.ready.then(observe);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();`;

export const bridgeJs = (cardId: CardId): string => BRIDGE_TEMPLATE.replace("__CARD_ID__", JSON.stringify(cardId));

/** Live palette switch: the board posts `desk:palette` and the card swaps its `#desk-palette` sheet without reloading. */
export const paletteSwitchJs = (): string => {
  const sheets = Object.fromEntries(PALETTES.map((palette) => [palette, paletteCss(palette)]));
  return `(() => {
  const sheets = ${JSON.stringify(sheets).replaceAll("<", "\\u003c")};
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== parent || !data || data.type !== "desk:palette" || !Object.hasOwn(sheets, data.palette)) return;
    const el = document.getElementById("desk-palette");
    if (el) el.textContent = sheets[data.palette];
  });
})();`;
};

export interface SandboxCard {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly content: string;
}

const insertAfter = (html: string, pattern: RegExp, insert: string): string | null => {
  const match = pattern.exec(html);
  if (match === null) return null;
  const at = match.index + match[0].length;
  return `${html.slice(0, at)}${insert}${html.slice(at)}`;
};

const HEAD_OPEN_RE = /<head\b[^>]*>/i;
const HTML_OPEN_RE = /<html\b[^>]*>/i;
const BODY_OPEN_RE = /<body\b[^>]*>/i;

/** Splices Draugh's head and body preludes into a full HTML document the card authored itself. */
const injectIntoDocument = (html: string, head: string, body: string): string => {
  const withHead = insertAfter(html, HEAD_OPEN_RE, head) ?? insertAfter(html, HTML_OPEN_RE, `<head>${head}</head>`);
  const doc = withHead ?? `${head}${html}`;
  return insertAfter(doc, BODY_OPEN_RE, body) ?? `${doc}${body}`;
};

const RICH_KINDS: ReadonlySet<CardKind> = new Set(["md", "diff"]);

const HTML_ASSET_ATTR_RE = /\b(src|poster)\s*=\s*(["'])(\/a\/[a-z0-9][a-z0-9_.-]{0,136})\2/gi;

/** Rewrites root-relative `/a/:id` `src` and `poster` attributes in HTML cards onto Draugh's main origin. */
const rewriteHtmlAssetUrls = (html: string, mainOrigin: string): string =>
  html.replace(
    HTML_ASSET_ATTR_RE,
    (_match, attr: string, quote: string, path: string) => `${attr}=${quote}${mainOrigin}${path}${quote}`,
  );

const cardBody = (card: SandboxCard, mainOrigin: string): string | Promise<string> => {
  if (card.kind === "html") return rewriteHtmlAssetUrls(card.content, mainOrigin);
  if (card.kind === "md") return renderMarkdownCard(card.content, mainOrigin);
  if (card.kind === "diff") return renderDiffCard(card.content);
  return `<pre class="desk-text">${escapeHtml(card.content)}</pre>`;
};

/** Instrument Sans and the editorial Markdown / diff sheet, only for the kinds Draugh renders itself. */
const richHead = (kind: CardKind): string =>
  RICH_KINDS.has(kind) ? `${CARD_FONT_LINK}<style id="desk-rich">${RICH_CARD_CSS}</style>` : "";

/**
 * Full `/s/:id` document: palette variables, `#arrow` defs, and the parent bridge around the card. `mainOrigin`
 * rewrites HTML and Markdown `/a/:id` images and videos onto Draugh's main origin, the only asset host CSP allows.
 */
export const renderSandboxDocument = async (
  card: SandboxCard,
  palette: Palette,
  mainOrigin: string,
): Promise<string> => {
  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="desk-palette">${paletteCss(palette)}</style>`,
    richHead(card.kind),
    `<script>${bridgeJs(card.id)}</script>`,
    `<script>${paletteSwitchJs()}</script>`,
  ].join("");
  const body = await cardBody(card, mainOrigin);
  if (card.kind === "html" && HTML_OPEN_RE.test(body)) return injectIntoDocument(body, head, ARROW_DEFS);
  return `<!doctype html><html><head>${head}</head><body>${ARROW_DEFS}${body}</body></html>`;
};

export interface SandboxServerDeps {
  /** Loads the card bytes at `rev` (a revision number or commit SHA), or the latest when `rev` is null. */
  readonly loadCard: (id: CardId, rev: string | null, board: BoardId) => Promise<SandboxCard | null>;
  /** Draugh's main origin, allowed in `img-src` / `media-src` for `/a/:id` assets. */
  readonly mainOrigin: string;
  readonly tailnetOnly: boolean;
}

const DEFAULT_PALETTE: Palette = "night";

const parsePalette = (raw: string | null): Palette => PALETTES.find((palette) => palette === raw) ?? DEFAULT_PALETTE;

const sendPlain = (res: ServerResponse, status: number, text: string): void => {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(text);
};

const SANDBOX_PATH_RE = /^\/s\/(?<id>[^/]+)$/;

const serveCard = async (deps: SandboxServerDeps, url: URL, res: ServerResponse): Promise<void> => {
  const rawId = SANDBOX_PATH_RE.exec(url.pathname)?.groups?.["id"];
  const id = rawId === undefined ? null : parseCardId(rawId);
  const board = parseBoardId(url.searchParams.get("board") ?? DEFAULT_BOARD_ID);
  if (id === null || board === null) return sendPlain(res, 404, "not found");
  const card = await deps.loadCard(id, url.searchParams.get("rev"), board);
  if (card === null) return sendPlain(res, 404, "card not found");
  const html = await renderSandboxDocument(card, parsePalette(url.searchParams.get("palette")), deps.mainOrigin);
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Content-Security-Policy": sandboxCsp(deps.mainOrigin),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.end(html);
};

const routeSandbox = async (deps: SandboxServerDeps, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  if (deps.tailnetOnly && !isTailnetOrLoopbackIp(req.socket.remoteAddress ?? "")) {
    return sendPlain(res, 401, "tailnet or loopback only");
  }
  if (req.method !== "GET") return sendPlain(res, 405, "method not allowed");
  const url = new URL(req.url ?? "/", "http://sandbox.invalid");
  if (url.pathname === "/health") return sendPlain(res, 200, "ok");
  return serveCard(deps, url, res);
};

/** Isolated `/s/:id` server for the sandbox port (`:4243`). */
export const createSandboxServer = (deps: SandboxServerDeps): Server =>
  createServer((req, res) => {
    routeSandbox(deps, req, res).catch(() => sendPlain(res, 500, "internal error"));
  });
