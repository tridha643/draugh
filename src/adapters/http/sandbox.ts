import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  PALETTES,
  parseCardId,
  type CardId,
  type CardKind,
  type CardMeta,
  type HtmlKit,
  type Palette,
} from "../../domain/board.ts";
import { DEFAULT_BOARD_ID, parseBoardId, type BoardId } from "../../domain/workspace.ts";
import { viaServe } from "./serve-socket.ts";
import { isTailnetOrLoopbackIp, type PublicReadMode } from "../../domain/env.ts";
import { escapeHtml } from "../../domain/views.ts";
import { publicOrigin, validatedHost } from "./access.ts";
import type { RenderTokenScope } from "./render-token.ts";
import { createSandboxAssetCatalog, type SandboxStaticAsset } from "./sandbox-assets.ts";
import {
  CARD_FONT_LINK,
  RICH_CARD_CSS,
  renderCodeCard,
  renderDiffCard,
  renderJsonCard,
  renderMarkdownCard,
  renderTerminalCard,
} from "../card-render/rich-card.ts";
import {
  compressCached,
  createLruCache,
  etagMatches,
  preferredEncoding,
  strongEtag,
  type CacheStatus,
  type EncodedCache,
  type LruCache,
  type LruLimits,
} from "./http-cache.ts";
import { renderShaderCard } from "../card-render/shader-card.ts";
import { ARROW_DEFS, HTML_KIT_CSS, PALETTE_TOKENS, kitAssets, paletteCss } from "../card-render/surface-kit.ts";
import { TRACE_CARD_CSS, renderTraceCard } from "../card-render/trace-card.ts";

export { ARROW_DEFS, HTML_KIT_CSS, PALETTE_TOKENS, kitAssets, paletteCss };

/** Script, style, and font CDNs an `/s/:id` card may load from; matches Sideshow's allowlist. */
export const CDN_ALLOWLIST = [
  "https://cdnjs.cloudflare.com",
  "https://esm.sh",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
] as const;

/** Unique parent origins allowed to frame `/s/:id` and exchange `postMessage` with it. */
export const allowedParentOrigins = (
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string> = [],
): ReadonlyArray<string> => [...new Set([mainOrigin, ...extraParentOrigins])];

/**
 * Opaque-origin iframe policy: inline + allowlisted CDN scripts/styles/fonts (including Tabler icons),
 * no network reads (`connect-src 'none'`), https + Draugh's main origin for `/a/:id` images and videos,
 * nested http(s) frames for web embed cards, and `frame-ancestors` pinned to Draugh's main origin plus any
 * explicitly configured embed host origins. `sandbox allow-scripts` keeps a card opened directly in a tab
 * as isolated as it is inside the board's sandboxed iframe.
 */
export const sandboxCsp = (
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string> = [],
  externalAssetOrigin?: string,
): string => {
  const cdns = CDN_ALLOWLIST.join(" ");
  const scriptAndStyle = externalAssetOrigin === undefined ? cdns : `${externalAssetOrigin} ${cdns}`;
  const ancestors = allowedParentOrigins(mainOrigin, extraParentOrigins).join(" ");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${scriptAndStyle}`,
    `style-src 'unsafe-inline' ${scriptAndStyle}`,
    `font-src ${cdns} data:`,
    `img-src https: ${ancestors} data: blob:`,
    `media-src https: ${ancestors} data: blob:`,
    "connect-src 'none'",
    "frame-src https: http:",
    `frame-ancestors ${ancestors}`,
    "base-uri 'none'",
    "form-action 'none'",
    "sandbox allow-scripts",
  ].join("; ");
};

/** Flip window for detecting an `A -> B -> A` height 2-cycle (scrollbar reflow thrash). */
export const OSCILLATION_WINDOW_MS = 250;
/** Quiet period after the last resize before a settled re-measure. */
export const TRAILING_MEASURE_MS = 350;

/** How long one wheel gesture stays with the surface it started on (card scroll vs board); mirrors the board's lock. */
export const WHEEL_LOCK_MS = 350;

/** Hairline inspect overlay: agent cobalt (`--blue`). */
const INSPECT_COLOR = "#2f3cff";
const MAX_SELECTOR_CHARS = 240;
const MAX_TAG_CHARS = 40;
const MAX_TEXT_SNIPPET_CHARS = 240;
const MAX_OUTER_HTML_CHARS = 600;
const MAX_STYLE_VALUE_CHARS = 160;
/** Longest `sendPrompt` text a card may post; the board prefixes it and stores it as a mark note. */
export const MAX_PROMPT_CHARS = 4000;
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
 * `<html>`, so a card can shrink), `openLink` / `copyToClipboard` / `sendPrompt`, the
 * `desk:inspect` element picker that answers with `desk:element-picked`, `desk:escape` so
 * Escape pressed inside an engaged card hands the keyboard back to the board, and `desk:switch-board` so the
 * board-switch shortcut (Cmd+Option+Up/Down, or Alt+[ / Alt+]) works while focus is inside the card.
 * Board gestures never die inside an engaged card: `desk:wheel` forwards pinch-zoom and any wheel tick the card
 * cannot scroll (horizontal without overflow, or vertical past an edge), `desk:gesture` forwards Safari pinch, and
 * `desk:key` forwards Space and the canvas shortcuts (⌘/Ctrl + − 0 K anywhere; Space, Shift+1, ? outside text fields).
 * An `/a/:id` image, video or poster that fails to load is requested with `desk:asset`: browsers may withhold the
 * reader's `SameSite` login cookie from this opaque origin, so the board fetches the file and posts it back.
 * `__CARD_ID__` is replaced with the JSON-encoded card id.
 */
const BRIDGE_TEMPLATE = `(() => {
  const cardId = __CARD_ID__;
  const allowedOrigins = __ALLOWED_ORIGINS__;
  const ancestorOrigin = typeof location !== "undefined" && location.ancestorOrigins ? location.ancestorOrigins[0] : "";
  let targetOrigin = allowedOrigins.length === 1 ? allowedOrigins[0] : (allowedOrigins.includes(ancestorOrigin) ? ancestorOrigin : "");
  const post = (msg) => {
    const payload = Object.assign({ cardId }, msg);
    if (targetOrigin) { parent.postMessage(payload, targetOrigin); return; }
    for (const origin of allowedOrigins) parent.postMessage(payload, origin);
  };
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
  const sendPrompt = (text) => {
    const prompt = String(text).replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]/g, "").trim().slice(0, ${MAX_PROMPT_CHARS});
    if (prompt) post({ type: "desk:send-prompt", text: prompt });
  };
  window.desk = { openLink, copyToClipboard, sendPrompt };
  window.openLink = openLink;
  window.copyToClipboard = copyToClipboard;
  window.sendPrompt = sendPrompt;
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (link && /^https?:/i.test(link.href)) { event.preventDefault(); openLink(link.href); }
  });
  const awaitingAssets = new Map();
  const requestAsset = (src, apply) => {
    let url;
    try { url = new URL(src); } catch { return; }
    if (!allowedOrigins.includes(url.origin) || !url.pathname.startsWith("/a/")) return;
    const waiting = awaitingAssets.get(url.pathname);
    if (waiting) { waiting.push(apply); return; }
    awaitingAssets.set(url.pathname, [apply]);
    post({ type: "desk:asset", path: url.pathname });
  };
  const receiveAsset = (path, blob) => {
    const waiting = awaitingAssets.get(path) || [];
    awaitingAssets.delete(path);
    if (waiting.length > 0) { const href = URL.createObjectURL(blob); for (const apply of waiting) apply(href); }
  };
  document.addEventListener("error", (event) => {
    const el = event.target;
    if (!(el instanceof Element) || !/^(IMG|VIDEO|AUDIO|SOURCE)$/.test(el.tagName)) return;
    const media = el.tagName === "SOURCE" ? el.parentElement : el;
    requestAsset(el.src, (href) => { if (media === el || !media.src) media.src = href; });
  }, true);
  const checkPosters = () => {
    for (const video of document.querySelectorAll("video[poster]")) {
      const probe = new Image();
      probe.onerror = () => requestAsset(video.poster, (href) => { video.poster = href; });
      probe.src = video.poster;
    }
  };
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
  const semantic = (el) => el.closest("[data-draugh-target]") || el;
  const selectorOf = (el) => {
    if (el.hasAttribute("data-draugh-target")) {
      const selector = "[data-draugh-target=" + JSON.stringify(el.getAttribute("data-draugh-target")) + "]";
      if (selector.length <= ${MAX_SELECTOR_CHARS}) return selector;
    }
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
    if (item.selector.startsWith("[data-draugh-target=")) return direct;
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
    if (inspecting && isPickable(event.target)) show(semantic(event.target));
  }, true);
  document.addEventListener("click", (event) => {
    if (!inspecting) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!isPickable(event.target)) return;
    const el = semantic(event.target);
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
  const boardStep = (event) => {
    if (!event.altKey || event.ctrlKey || event.shiftKey) return 0;
    if (event.metaKey) return event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    return event.code === "BracketLeft" ? -1 : event.code === "BracketRight" ? 1 : 0;
  };
  const isEditable = (el) => el instanceof Element && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName));
  const ZOOM_KEYS = new Set(["+", "=", "-", "_", "0"]);
  const ZOOM_CODES = new Set(["Equal", "Minus", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0"]);
  const boardShortcut = (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod) return !event.altKey && (ZOOM_KEYS.has(event.key) || ZOOM_CODES.has(event.code) || String(event.key).toLowerCase() === "k");
    if (event.altKey || isEditable(event.target)) return false;
    return event.code === "Space" || (event.shiftKey && event.code === "Digit1") || event.key === "?";
  };
  const forwardKey = (event, phase) => post({
    type: "desk:key", phase, key: String(event.key), code: String(event.code),
    metaKey: Boolean(event.metaKey), ctrlKey: Boolean(event.ctrlKey), shiftKey: Boolean(event.shiftKey), altKey: Boolean(event.altKey),
  });
  document.addEventListener("keyup", (event) => {
    if (event.code === "Space") forwardKey(event, "up");
  }, true);
  document.addEventListener("keydown", (event) => {
    const step = boardStep(event);
    if (step !== 0) { event.preventDefault(); post({ type: "desk:switch-board", step }); return; }
    if (boardShortcut(event)) { event.preventDefault(); forwardKey(event, "down"); return; }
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
  const scrollsInside = (el, horizontal, delta) => {
    const style = getComputedStyle(el);
    const overflow = horizontal ? style.overflowX : style.overflowY;
    if (overflow !== "auto" && overflow !== "scroll") return false;
    const pos = horizontal ? el.scrollLeft : el.scrollTop;
    const max = horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
    return delta < 0 ? pos > 0 : pos < max - 1;
  };
  const cardConsumes = (event, horizontal) => {
    const delta = horizontal ? event.deltaX : event.deltaY;
    const root = document.documentElement;
    for (let el = event.target instanceof Element ? event.target : null; el && el !== root && el !== document.body; el = el.parentElement) {
      if (scrollsInside(el, horizontal, delta)) return true;
    }
    const pos = horizontal ? window.scrollX || 0 : window.scrollY || 0;
    const max = horizontal ? root.scrollWidth - (window.innerWidth || 0) : root.scrollHeight - (window.innerHeight || 0);
    return delta < 0 ? pos > 0 : pos < max - 1;
  };
  let wheelOwner = "", wheelAt = -Infinity;
  addEventListener("wheel", (event) => {
    const zoom = event.ctrlKey || event.metaKey;
    if (!zoom) {
      const fresh = event.timeStamp - wheelAt <= ${WHEEL_LOCK_MS};
      wheelAt = event.timeStamp;
      wheelOwner = fresh ? wheelOwner : cardConsumes(event, Math.abs(event.deltaX) > Math.abs(event.deltaY)) ? "card" : "board";
      if (wheelOwner === "card") return;
    }
    event.preventDefault();
    post({
      type: "desk:wheel", deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
      ctrlKey: Boolean(event.ctrlKey), metaKey: Boolean(event.metaKey), shiftKey: Boolean(event.shiftKey), clientX: event.clientX, clientY: event.clientY,
    });
  }, { passive: false });
  for (const phase of ["start", "change", "end"]) {
    addEventListener("gesture" + phase, (event) => {
      event.preventDefault();
      post({ type: "desk:gesture", phase, scale: event.scale, clientX: event.clientX, clientY: event.clientY });
    }, { passive: false });
  }
  let declaration = "";
  const applyProps = (values) => {
    window.dispatchEvent(new CustomEvent("draugh:props", { detail: values }));
    reportAnchors(true);
  };
  const initProps = () => {
    const script = document.getElementById?.("draugh-props");
    if (!script || script.type !== "application/json") return;
    try {
      declaration = script.textContent;
      const { controls, values = {} } = JSON.parse(declaration);
      const resolved = Object.fromEntries(controls.map(c => [c.key, Object.hasOwn(values, c.key) ? values[c.key] : c.default]));
      post({ type: "desk:props-ready", declaration });
      applyProps(resolved);
    } catch {}
  };
  addEventListener("scroll", reportScroll, { passive: true });
  addEventListener("resize", () => reportAnchors(false), { passive: true });
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== parent || !allowedOrigins.includes(event.origin) || !data) return;
    targetOrigin = event.origin;
    if (data.type === "desk:props" && declaration && data.declaration === declaration) applyProps(data.values);
    if (data.type === "desk:asset" && data.blob) receiveAsset(data.path, data.blob);
    if (data.type === "desk:inspect") setInspect(Boolean(data.enabled));
    if (data.type === "desk:scroll" && typeof data.dy === "number" && isFinite(data.dy)) {
      if (typeof window.scrollBy === "function") window.scrollBy(0, data.dy);
      reportScroll();
    }
    if (data.type === "desk:resolve-anchor" && typeof data.requestId === "string" && typeof data.x === "number" && typeof data.y === "number") {
      const hit = document.elementFromPoint(data.x, data.y);
      const target = hit ? hit.closest("[data-draugh-target]") || anchorTargetOf(hit, data.x, data.y) : (document.body || null);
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
    initProps();
    checkPosters();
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

const jsonForScript = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export const bridgeJs = (cardId: CardId, mainOrigin: string, extraParentOrigins: ReadonlyArray<string> = []): string =>
  BRIDGE_TEMPLATE.replace("__CARD_ID__", jsonForScript(cardId)).replace(
    "__ALLOWED_ORIGINS__",
    jsonForScript(allowedParentOrigins(mainOrigin, extraParentOrigins)),
  );

const PALETTE_SHEETS_JSON = jsonForScript(
  Object.fromEntries(PALETTES.map((palette) => [palette, paletteCss(palette)])),
);

/** Live palette switch: the board posts `desk:palette` and the card swaps its `#desk-palette` sheet without reloading. */
const PALETTE_SWITCH_TEMPLATE = `(() => {
  const sheets = ${PALETTE_SHEETS_JSON};
  const allowedOrigins = __ALLOWED_ORIGINS__;
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== parent || !allowedOrigins.includes(event.origin) || !data || data.type !== "desk:palette" || !Object.hasOwn(sheets, data.palette)) return;
    const el = document.getElementById("desk-palette");
    if (el) el.textContent = sheets[data.palette];
  });
})();`;

export const paletteSwitchJs = (mainOrigin: string, extraParentOrigins: ReadonlyArray<string> = []): string =>
  PALETTE_SWITCH_TEMPLATE.replace(
    "__ALLOWED_ORIGINS__",
    jsonForScript(allowedParentOrigins(mainOrigin, extraParentOrigins)),
  );

/** Immutable content-hashed `/s/_assets/*` bundles served when a caller opts in via `?assets=external`. */
const SANDBOX_ASSETS = createSandboxAssetCatalog(BRIDGE_TEMPLATE, PALETTE_SWITCH_TEMPLATE);

export interface SandboxCard {
  readonly id: CardId;
  readonly kind: CardKind;
  readonly content: string;
  /** Content version (`baseVersion` or commit SHA) for O(1) render-cache keys without hashing `content`. */
  readonly version?: string | undefined;
  readonly kits?: ReadonlyArray<HtmlKit> | undefined;
  /** Render hints for `code`, `terminal`, and `diff` cards. */
  readonly meta?: CardMeta | undefined;
  /** Card title, shown in the terminal window chrome. */
  readonly title?: string | undefined;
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

const RICH_HEAD = `${CARD_FONT_LINK}<style id="desk-rich">${RICH_CARD_CSS}</style>`;

/** Instrument Sans and the sheet for each kind Draugh renders itself: editorial rich cards, or trace rows. */
const HEAD_BY_KIND: ReadonlyMap<CardKind, string> = new Map([
  ["md", RICH_HEAD],
  ["diff", RICH_HEAD],
  ["code", RICH_HEAD],
  ["terminal", RICH_HEAD],
  ["json", RICH_HEAD],
  ["trace", `${CARD_FONT_LINK}<style id="desk-trace">${TRACE_CARD_CSS}</style>`],
]);

const HTML_ASSET_ATTR_RE = /\b(src|poster)\s*=\s*(["'])(\/a\/[a-z0-9][a-z0-9_.-]{0,136})\2/gi;

/** Rewrites root-relative `/a/:id` `src` and `poster` attributes in HTML cards onto Draugh's main origin. */
const rewriteHtmlAssetUrls = (html: string, mainOrigin: string): string =>
  html.replace(
    HTML_ASSET_ATTR_RE,
    (_match, attr: string, quote: string, path: string) => `${attr}=${quote}${mainOrigin}${path}${quote}`,
  );

type BodyRenderer = (card: SandboxCard, mainOrigin: string) => string | Promise<string>;

/** Kinds Draugh renders itself; any other non-HTML kind shows as escaped text. */
const BODY_RENDERERS: ReadonlyMap<CardKind, BodyRenderer> = new Map<CardKind, BodyRenderer>([
  ["html", (card, mainOrigin) => rewriteHtmlAssetUrls(card.content, mainOrigin)],
  ["md", (card, mainOrigin) => renderMarkdownCard(card.content, mainOrigin)],
  ["diff", (card) => renderDiffCard(card.content, card.meta?.diffLayout)],
  ["code", (card) => renderCodeCard(card.content, card.meta)],
  ["terminal", (card) => renderTerminalCard(card.content, card.meta, card.title ?? "terminal")],
  ["json", (card) => renderJsonCard(card.content)],
  ["shader", (card) => renderShaderCard(card.content)],
  ["trace", (card, mainOrigin) => renderTraceCard(card.content, mainOrigin)],
]);

export const cardBody = (card: SandboxCard, mainOrigin: string): string | Promise<string> =>
  BODY_RENDERERS.get(card.kind)?.(card, mainOrigin) ?? `<pre class="desk-text">${escapeHtml(card.content)}</pre>`;

export const richHead = (kind: CardKind): string => HEAD_BY_KIND.get(kind) ?? "";

/** Built-in Sideshow kit plus any requested opt-in kits, injected for HTML cards only. */
export const htmlKitHead = (card: SandboxCard): string => {
  if (card.kind !== "html") return "";
  const kit = kitAssets(card.kits);
  const optInCss = kit.css === "" ? "" : `<style id="desk-kits">${kit.css}</style>`;
  const optInJs = kit.js === "" ? "" : `<script>${kit.js}</script>`;
  return `<style id="desk-kit">${HTML_KIT_CSS}</style>${optInCss}${optInJs}`;
};

const stylesheetLink = (origin: string, asset: SandboxStaticAsset): string =>
  `<link rel="stylesheet" href="${origin}${asset.path}">`;

const scriptTag = (origin: string, asset: SandboxStaticAsset): string =>
  `<script src="${origin}${asset.path}"></script>`;

const externalRichHead = (kind: CardKind, origin: string): string => {
  if (kind === "trace") return `${CARD_FONT_LINK}${stylesheetLink(origin, SANDBOX_ASSETS.traceCardCss)}`;
  return HEAD_BY_KIND.has(kind) ? `${CARD_FONT_LINK}${stylesheetLink(origin, SANDBOX_ASSETS.richCardCss)}` : "";
};

const externalHtmlKitHead = (card: SandboxCard, origin: string): string => {
  if (card.kind !== "html") return "";
  const parts = [stylesheetLink(origin, SANDBOX_ASSETS.htmlKitCss)];
  for (const kit of new Set(card.kits ?? [])) {
    const css = SANDBOX_ASSETS.kitCss.get(kit);
    if (css !== undefined) parts.push(stylesheetLink(origin, css));
    const js = SANDBOX_ASSETS.kitJs.get(kit);
    if (js !== undefined) parts.push(scriptTag(origin, js));
  }
  return parts.join("");
};

const wrapSandboxDocument = (
  card: SandboxCard,
  body: string,
  palette: Palette,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): string => {
  const baseHead = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="desk-palette">${paletteCss(palette)}</style>`,
  ];
  const tailHead =
    externalAssetOrigin === undefined
      ? [
          htmlKitHead(card),
          richHead(card.kind),
          `<script>${bridgeJs(card.id, mainOrigin, extraParentOrigins)}</script>`,
          `<script>${paletteSwitchJs(mainOrigin, extraParentOrigins)}</script>`,
        ]
      : [
          externalHtmlKitHead(card, externalAssetOrigin),
          externalRichHead(card.kind, externalAssetOrigin),
          `<script id="desk-boot" type="application/json">${jsonForScript({
            cardId: card.id,
            allowedOrigins: allowedParentOrigins(mainOrigin, extraParentOrigins),
          })}</script>`,
          scriptTag(externalAssetOrigin, SANDBOX_ASSETS.bridge),
          scriptTag(externalAssetOrigin, SANDBOX_ASSETS.paletteSwitch),
        ];
  const head = [...baseHead, ...tailHead].join("");
  if (card.kind === "html" && HTML_OPEN_RE.test(body)) return injectIntoDocument(body, head, ARROW_DEFS);
  return `<!doctype html><html><head>${head}</head><body>${ARROW_DEFS}${body}</body></html>`;
};

/**
 * Full `/s/:id` document: palette variables, Sideshow HTML kit, `#arrow` defs, and the parent bridge around
 * the card. HTML and Markdown `/a/:id` images and videos, and a trace's `/a/:id` download, are rewritten onto
 * `assetOrigin`; `""` keeps them relative to the document.
 */
export const renderSandboxDocument = async (
  card: SandboxCard,
  palette: Palette,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string> = [],
  assetOrigin = mainOrigin,
  externalAssetOrigin?: string,
): Promise<string> =>
  wrapSandboxDocument(
    card,
    await cardBody(card, assetOrigin),
    palette,
    mainOrigin,
    extraParentOrigins,
    externalAssetOrigin,
  );

/** A rendered `/s/:id` document: immutable UTF-8 bytes, strong `ETag`, and lazy compressed variants. */
interface RenderedDocument {
  readonly body: Buffer;
  readonly etag: string;
  readonly encoded: EncodedCache;
}

/** Rendered-document cache bounds: up to 128 documents and 16 MiB of HTML. */
const RENDER_CACHE_LIMITS: LruLimits = { maxEntries: 128, maxBytes: 16 * 1024 * 1024 };
/** Palette-independent card-body cache bounds: avoids re-running highlighting/diff/Markdown across palettes. */
const BODY_CACHE_LIMITS: LruLimits = { maxEntries: 512, maxBytes: 16 * 1024 * 1024 };

type RenderCache = LruCache<string, RenderedDocument>;

interface SandboxCaches {
  readonly docs: RenderCache;
  readonly bodies: LruCache<string, string>;
  readonly csp: Map<string, string>;
}

const contentIdentity = (card: SandboxCard, prefix: string): string =>
  card.version !== undefined
    ? `${prefix}:${card.version}:${card.content.length}`
    : createHash("sha256").update(prefix).update(card.content).digest("base64url");

const bodyKey = (card: SandboxCard, assetOrigin: string): string =>
  contentIdentity(card, JSON.stringify([card.kind, card.title, card.meta, assetOrigin]));

/**
 * Cache key for a rendered document. Uses `(id, kind, title, kits, meta, palette, origins, version, content.length)`
 * directly when `card.version` is known (`baseVersion` or revision SHA), avoiding a full-body SHA-256 on every hit, and
 * falls back to hashing `card.content` only when `version` is absent.
 */
const renderKey = (
  card: SandboxCard,
  palette: Palette,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): string =>
  contentIdentity(
    card,
    JSON.stringify([
      card.id,
      card.kind,
      card.title,
      card.kits,
      card.meta,
      palette,
      mainOrigin,
      extraParentOrigins,
      externalAssetOrigin,
    ]),
  );

const cachedCardBody = async (
  bodies: LruCache<string, string>,
  card: SandboxCard,
  assetOrigin: string,
): Promise<string> => {
  const key = bodyKey(card, assetOrigin);
  const cached = bodies.get(key);
  if (cached !== undefined) return cached;
  const rendered = await cardBody(card, assetOrigin);
  bodies.set(key, rendered);
  return rendered;
};

/** `renderSandboxDocument` behind the cache; a hit skips Markdown, highlighting, Mermaid, and diff rendering. */
const renderCachedDocument = async (
  caches: SandboxCaches,
  card: SandboxCard,
  palette: Palette,
  { mainOrigin, assetOrigin }: Pick<SandboxServerDeps, "mainOrigin" | "assetOrigin">,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): Promise<readonly [RenderedDocument, CacheStatus]> => {
  const key = renderKey(card, palette, mainOrigin, extraParentOrigins, externalAssetOrigin);
  const cached = caches.docs.get(key);
  if (cached !== undefined) return [cached, "hit"];
  const bodyHtml = await cachedCardBody(caches.bodies, card, assetOrigin ?? mainOrigin);
  const html = wrapSandboxDocument(card, bodyHtml, palette, mainOrigin, extraParentOrigins, externalAssetOrigin);
  const body = Buffer.from(html, "utf8");
  const doc: RenderedDocument = { body, etag: strongEtag(body), encoded: {} };
  caches.docs.set(key, doc);
  return [doc, "miss"];
};

interface SandboxServerDeps {
  /** Loads the card bytes at `rev` (a revision number or commit SHA), or the latest when `rev` is null. */
  readonly loadCard: (id: CardId, rev: string | null, board: BoardId) => Promise<SandboxCard | null>;
  /** Draugh's main origin, allowed in `img-src` / `media-src` for `/a/:id` assets and in `frame-ancestors`. */
  readonly mainOrigin: string;
  /** Where cards load `/a/:id` assets from (default `mainOrigin`); `""` when Draugh's own server also serves `/s/:id`. */
  readonly assetOrigin?: string;
  readonly tailnetOnly: boolean;
  /** Additional origins explicitly allowed to frame `/s/:id` and exchange `postMessage` with it. */
  readonly allowedParentOrigins?: ReadonlyArray<string>;
  /** Trust `X-Forwarded-Host` / `X-Forwarded-Proto` from a reverse proxy (default `false`). */
  readonly trustProxy?: boolean;
  /** Anonymous read mode; `"off"` (default) requires a valid signed `?rt=` render token on `/s/:id`. */
  readonly publicRead?: PublicReadMode;
  /** Verifies `?rt=` HMAC-SHA256 render tokens when `publicRead === "off"`. */
  readonly verifyRenderToken?: (token: string, scope: RenderTokenScope) => boolean;
}

const DEFAULT_PALETTE: Palette = "night";

const parsePalette = (raw: string | null): Palette => PALETTES.find((palette) => palette === raw) ?? DEFAULT_PALETTE;

const sendPlain = (
  res: ServerResponse,
  status: number,
  text: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void => {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    ...extraHeaders,
  });
  res.end(text);
};

interface SandboxRequest {
  readonly deps: SandboxServerDeps;
  readonly caches: SandboxCaches;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
}

const LOOPBACK_HOSTS: ReadonlyArray<string> = ["127.0.0.1", "localhost"];

const isLoopbackPeer = (rawIp: string | undefined): boolean => {
  const ip = (rawIp ?? "").trim().toLowerCase();
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
};

interface SandboxOriginRequest {
  readonly headers: IncomingMessage["headers"];
  readonly socket: { readonly remoteAddress?: string | undefined };
}

const forwardedHttps = (req: SandboxOriginRequest, trustProxy: boolean): boolean => {
  if (!trustProxy && !isLoopbackPeer(req.socket.remoteAddress)) return false;
  const raw = req.headers["x-forwarded-proto"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return first !== undefined && first.split(",", 1)[0]?.trim().toLowerCase() === "https";
};

const loopbackSiblings = (main: URL, portSuffix: string): ReadonlyArray<string> =>
  LOOPBACK_HOSTS.map((alias) => `${main.protocol}//${alias}${portSuffix}`);

/** The proxied page on Draugh's own port, plus the default HTTPS port where Tailscale Serve and exe.dev publish it. */
const requestSiblingOrigins = (
  req: SandboxOriginRequest,
  main: URL,
  portSuffix: string,
  trustProxy: boolean,
): ReadonlyArray<string> => {
  const forwardedHost = trustProxy ? validatedHost(req.headers["x-forwarded-host"]) : null;
  const host = forwardedHost ?? validatedHost(req.headers.host);
  const hostUrl = host === null ? null : URL.parse(`http://${host}`);
  if (hostUrl === null) return [];
  if (!forwardedHttps(req, trustProxy)) return [`${main.protocol}//${hostUrl.hostname}${portSuffix}`];
  return [`https://${hostUrl.hostname}${portSuffix}`, `https://${hostUrl.hostname}`];
};

/**
 * Extra parent origins allowed for one `/s/:id` request without trusting client `Origin`/`Referer`.
 * Active when Draugh binds loopback (covering `localhost` and an HTTPS proxy publishing `https://<host>:4243`)
 * or when `trustProxy` is explicitly enabled; explicit non-loopback `mainOrigin` without `trustProxy` stays pinned.
 */
export const requestParentOrigins = (
  req: SandboxOriginRequest,
  deps: Pick<SandboxServerDeps, "mainOrigin" | "allowedParentOrigins" | "trustProxy">,
): ReadonlyArray<string> => {
  const base = deps.allowedParentOrigins ?? [];
  const main = URL.parse(deps.mainOrigin);
  if (main === null) return base;
  const loopbackMain = LOOPBACK_HOSTS.includes(main.hostname.toLowerCase());
  const trustProxy = deps.trustProxy === true;
  if (!loopbackMain && !trustProxy) return base;
  const portSuffix = main.port === "" ? "" : `:${main.port}`;
  const extra = [
    ...base,
    ...(loopbackMain ? loopbackSiblings(main, portSuffix) : []),
    ...requestSiblingOrigins(req, main, portSuffix, trustProxy),
  ];
  return allowedParentOrigins(deps.mainOrigin, extra).slice(1);
};

const MAX_CSP_CACHE_ENTRIES = 64;

const cachedCsp = (
  cache: Map<string, string>,
  mainOrigin: string,
  extraParentOrigins: ReadonlyArray<string>,
  externalAssetOrigin?: string,
): string => {
  const key = JSON.stringify([mainOrigin, externalAssetOrigin, extraParentOrigins]);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const csp = sandboxCsp(mainOrigin, extraParentOrigins, externalAssetOrigin);
  if (cache.size !== MAX_CSP_CACHE_ENTRIES) cache.set(key, csp);
  return csp;
};

/** `no-cache` lets the browser keep the bytes but revalidate every load; `private` when auth-gated. */
const documentHeaders = (
  deps: SandboxServerDeps,
  cspCache: Map<string, string>,
  extraParentOrigins: ReadonlyArray<string>,
  etag: string,
  status: CacheStatus,
  externalAssetOrigin?: string,
) => ({
  "Content-Security-Policy": cachedCsp(cspCache, deps.mainOrigin, extraParentOrigins, externalAssetOrigin),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": (deps.publicRead ?? "off") === "off" ? "private, no-cache" : "no-cache",
  ETag: etag,
  "X-Desk-Cache": status,
  Vary: "Accept-Encoding",
});

const sendDocument = async (
  { req, res, deps, caches }: SandboxRequest,
  extraParentOrigins: ReadonlyArray<string>,
  [doc, status]: readonly [RenderedDocument, CacheStatus],
  externalAssetOrigin?: string,
): Promise<void> => {
  const headers = documentHeaders(deps, caches.csp, extraParentOrigins, doc.etag, status, externalAssetOrigin);
  if (etagMatches(req.headers["if-none-match"] ?? null, doc.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const encoding = preferredEncoding(req.headers["accept-encoding"] ?? null);
  const body = encoding === null ? doc.body : await compressCached(doc.body, encoding, doc.encoded);
  res.writeHead(200, {
    ...headers,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.byteLength,
    ...(encoding === null ? {} : { "Content-Encoding": encoding }),
  });
  res.end(body);
};

const SANDBOX_PATH_RE = /^\/s\/(?<id>[^/]+)$/;
const SANDBOX_ASSET_RE = /^\/s\/_assets\/(?<file>[a-z0-9._-]+)$/;

const serveSandboxAsset = async ({ req, res }: SandboxRequest, filename: string): Promise<void> => {
  const asset = SANDBOX_ASSETS.byFilename.get(filename);
  if (asset === undefined) return sendPlain(res, 404, "asset not found");
  const baseHeaders = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ETag: asset.etag,
    Vary: "Accept-Encoding",
  };
  if (etagMatches(req.headers["if-none-match"] ?? null, asset.etag)) {
    res.writeHead(304, baseHeaders);
    res.end();
    return;
  }
  const encoding = preferredEncoding(req.headers["accept-encoding"] ?? null);
  const body = encoding === null ? asset.body : await compressCached(asset.body, encoding, asset.encoded);
  res.writeHead(200, {
    ...baseHeaders,
    "Content-Type": asset.contentType,
    "Content-Length": body.byteLength,
    ...(encoding === null ? {} : { "Content-Encoding": encoding }),
  });
  res.end(body);
};

const isAuthorizedCardRequest = (deps: SandboxServerDeps, url: URL, scope: RenderTokenScope): boolean => {
  if ((deps.publicRead ?? "off") !== "off") return true;
  const token = url.searchParams.get("rt");
  return token !== null && deps.verifyRenderToken !== undefined && deps.verifyRenderToken(token, scope);
};

const serveCard = async (request: SandboxRequest, url: URL): Promise<void> => {
  const { deps, caches, req, res } = request;
  const rawId = SANDBOX_PATH_RE.exec(url.pathname)?.groups?.["id"];
  const id = rawId === undefined ? null : parseCardId(rawId);
  const board = parseBoardId(url.searchParams.get("board") ?? DEFAULT_BOARD_ID);
  if (id === null || board === null) return sendPlain(res, 404, "not found");
  const rev = url.searchParams.get("rev");
  if (!isAuthorizedCardRequest(deps, url, { boardId: board, cardId: id, rev })) {
    return sendPlain(res, 401, "unauthorized", { "Cache-Control": "no-store" });
  }
  const card = await deps.loadCard(id, rev, board);
  if (card === null) return sendPlain(res, 404, "card not found");
  const palette = parsePalette(url.searchParams.get("palette"));
  const extraParentOrigins = requestParentOrigins(req, deps);
  const externalAssetOrigin =
    url.searchParams.get("assets") === "external" ? publicOrigin(req, deps.trustProxy) : undefined;
  await sendDocument(
    request,
    extraParentOrigins,
    await renderCachedDocument(caches, card, palette, deps, extraParentOrigins, externalAssetOrigin),
    externalAssetOrigin,
  );
};

const fromTailnet = ({ socket }: IncomingMessage) =>
  viaServe(socket) || isTailnetOrLoopbackIp(socket.remoteAddress ?? "");

const routeSandbox = async (request: SandboxRequest): Promise<void> => {
  const { deps, req, res } = request;
  if (deps.tailnetOnly && !fromTailnet(req)) return sendPlain(res, 401, "tailnet or loopback only");
  if (req.method !== "GET") return sendPlain(res, 405, "method not allowed");
  const url = new URL(req.url ?? "/", "http://sandbox.invalid");
  if (url.pathname === "/health") return sendPlain(res, 200, "ok");
  const assetFile = SANDBOX_ASSET_RE.exec(url.pathname)?.groups?.["file"];
  if (assetFile !== undefined) return serveSandboxAsset(request, assetFile);
  return serveCard(request, url);
};

/** Isolated `/s/:id` server for the sandbox port (`:4243`), with its own rendered-document cache. */
export const createSandboxServer = (deps: SandboxServerDeps): Server => {
  const caches: SandboxCaches = {
    docs: createLruCache(RENDER_CACHE_LIMITS, (doc) => doc.body.byteLength),
    bodies: createLruCache(BODY_CACHE_LIMITS, (html) => Buffer.byteLength(html)),
    csp: new Map(),
  };
  return createServer((req, res) => {
    routeSandbox({ deps, caches, req, res }).catch(() => sendPlain(res, 500, "internal error"));
  });
};
