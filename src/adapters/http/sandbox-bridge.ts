import { PALETTES } from "../../domain/board-values.ts";
import type { CardId } from "../../domain/board-ids.ts";
import { paletteCss } from "../card-render/palette-tokens.ts";
import { allowedParentOrigins } from "./sandbox-csp.ts";

export const OSCILLATION_WINDOW_MS = 250;
export const TRAILING_MEASURE_MS = 350;

export const WHEEL_LOCK_MS = 350;
const SWIPE_GAP_MS = 80;
const FADING_STEP_PX = 3;

// why: Safari gives scrolling, 3D, blurred, fixed and animated content its own layer, and one inside the Board makes the whole Board a full-size layer.
const LAYER_CHECK_FIRST_MS = 400;
const LAYER_CHECK_EVERY_MS = 3_000;
const MAX_LAYER_CHECKS = 3_000;

const INSPECT_COLOR = "#2f3cff";
const MAX_SELECTOR_CHARS = 240;
const MAX_TAG_CHARS = 40;
const MAX_TEXT_SNIPPET_CHARS = 240;
const MAX_OUTER_HTML_CHARS = 600;
const MAX_STYLE_VALUE_CHARS = 160;
export const MAX_PROMPT_CHARS = 4000;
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
const STYLE_NOISE = ["", "none", "normal", "0px"];

// why: browsers may withhold the `SameSite` login cookie from this opaque origin, so `desk:asset` asks the board for the file.
export const BRIDGE_TEMPLATE = `(() => {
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
    placePin();
  };
  const LAYER_PROPS = /^(transform|translate|scale|rotate|perspective|opacity|filter|offset|backdropFilter|[wW]ebkitBackdropFilter)/;
  const scrolls = (style, el) =>
    (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth) || (/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight);
  const isLayered = (style) =>
    style.position === "fixed" || (style.backdropFilter || style.webkitBackdropFilter || "none") !== "none"
      || style.transformStyle === "preserve-3d" || style.transform.startsWith("matrix3d")
      || style.willChange.split(", ").some((name) => LAYER_PROPS.test(name.replace(/-(.)/g, (_, c) => c.toUpperCase())));
  const isFlat3d = (style, el) => style.transform !== "none" && el.computedStyleMap?.().get("transform")?.is2D === false;
  const hasLayeredPseudo = (el) => ["::before", "::after"].some((pseudo) => {
    const style = getComputedStyle(el, pseudo);
    return style.content !== "none" && isLayered(style);
  });
  const needsLayer = (el) => {
    if (/^(VIDEO|CANVAS|IFRAME|EMBED|OBJECT)$/.test(el.tagName)) return true;
    const style = getComputedStyle(el);
    return isLayered(style) || scrolls(style, el) || isFlat3d(style, el) || hasLayeredPseudo(el);
  };
  const animates = (animation) =>
    animation.playState === "running" && animation.effect.getKeyframes().some((frame) => Object.keys(frame).some((name) => LAYER_PROPS.test(name)));
  let unchecked = 0;
  const anyNeedsLayer = (root) => [...root.querySelectorAll("*")].some((el) => {
    if (unchecked-- <= 0) return true;
    return (el.getClientRects().length > 0 && needsLayer(el)) || (el.shadowRoot && anyNeedsLayer(el.shadowRoot));
  });
  const reportLayers = () => {
    unchecked = ${MAX_LAYER_CHECKS};
    post({ type: "desk:layers", needed: document.getAnimations().some(animates) || needsLayer(document.body) || anyNeedsLayer(document.body) });
  };
  let layerCheck = 0;
  const checkLayers = () => {
    reportLayers();
    layerCheck = setTimeout(checkLayers, ${LAYER_CHECK_EVERY_MS});
  };
  const setStill = (on) => {
    clearTimeout(layerCheck);
    if (on) layerCheck = setTimeout(checkLayers, ${LAYER_CHECK_FIRST_MS});
    if (on) document.documentElement.style.setProperty("overflow", "hidden", "important");
    else document.documentElement.style.removeProperty("overflow");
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
  let inspecting = false, box = null, badge = null, pinned = null, pinnedSelector = "", pin = null;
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
  const anchorTargetAt = (x, y) => {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return document.body || null;
    return hit.closest("[data-draugh-target]") || anchorTargetOf(hit, x, y);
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
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const outline = (mark, { x, y, w, h }) => Object.assign(mark.style, { display: "block", left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
  const placePin = () => {
    if (pinned && !pinned.isConnected) pinned = null;
    if (!pinned) { if (pin) pin.style.display = "none"; return; }
    pin = pin || overlay("box-sizing:border-box;border:2px solid ${INSPECT_COLOR};border-radius:2px;box-shadow:0 0 0 1px #fff");
    outline(pin, rectOf(pinned));
  };
  const show = (el) => {
    box = box || overlay("box-sizing:border-box;border:1px solid ${INSPECT_COLOR};background:rgba(47,60,255,0.06);border-radius:2px");
    badge = badge || overlay("font:500 10px/1 'IBM Plex Mono',ui-monospace,monospace;color:#fff;background:${INSPECT_COLOR};padding:3px 5px;border-radius:2px;white-space:nowrap");
    const r = rectOf(el);
    outline(box, r);
    badge.textContent = clip(labelOf(el), 60);
    Object.assign(badge.style, { display: "block", left: Math.max(0, r.x) + "px", top: Math.max(0, r.y - 18) + "px" });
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
    placePin();
    if (el === pinned) return;
    setInspect(false);
    const selector = selectorOf(el);
    const from = pinned && { selector: pinnedSelector, rect: rectOf(pinned) };
    if (!from) { pinned = el; pinnedSelector = selector; placePin(); }
    const page = document.documentElement;
    post({
      type: "desk:element-picked",
      selector,
      tag: clip(el.tagName.toLowerCase(), ${MAX_TAG_CHARS}),
      textSnippet: clip((el.textContent || "").replace(/\\s+/g, " ").trim(), ${MAX_TEXT_SNIPPET_CHARS}),
      outerHtmlSnippet: clip(el.outerHTML, ${MAX_OUTER_HTML_CHARS}),
      styles: stylesOf(el),
      rect: rectOf(el),
      page: { x: 0 - (window.scrollX || 0), y: 0 - (window.scrollY || 0), w: page.clientWidth, h: page.scrollHeight },
      ...(from ? { from } : {}),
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
  // why: only a Card on the canvas has a Board to answer these. Elsewhere they stay with the page.
  let boardInput = false;
  const boardShortcut = (event) => {
    if (!boardInput) return false;
    const mod = event.metaKey || event.ctrlKey;
    if (mod) return !event.altKey && (ZOOM_KEYS.has(event.key) || ZOOM_CODES.has(event.code) || String(event.key).toLowerCase() === "k");
    if (event.altKey || isEditable(event.target)) return false;
    return event.code === "Space" || (event.shiftKey && (event.code === "Digit1" || event.code === "Digit2")) || event.key === "?";
  };
  const forwardKey = (event, phase) => post({
    type: "desk:key", phase, key: String(event.key), code: String(event.code),
    metaKey: Boolean(event.metaKey), ctrlKey: Boolean(event.ctrlKey), shiftKey: Boolean(event.shiftKey), altKey: Boolean(event.altKey),
  });
  document.addEventListener("keyup", (event) => {
    if (boardInput && event.code === "Space") forwardKey(event, "up");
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
    placePin();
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
  let wheelOwner = "", wheelAt = -Infinity, lastStep = Infinity, swipeAbove = Infinity, scrollRest = 0;
  // The iframe moves with the Board, so its local pointer coordinates cannot identify a new swipe.
  const startsSwipe = (event, wait) => {
    const distance = Math.max(Math.abs(event.deltaX), Math.abs(event.deltaY));
    if (wait >= ${SWIPE_GAP_MS}) {
      const mayRestart = wait <= ${WHEEL_LOCK_MS} && lastStep <= ${FADING_STEP_PX} && distance >= lastStep;
      swipeAbove = mayRestart ? Math.max(${FADING_STEP_PX}, lastStep * 2) : Infinity;
    }
    lastStep = distance;
    if (distance <= swipeAbove) return false;
    swipeAbove = Infinity;
    return true;
  };
  addEventListener("wheel", (event) => {
    // Native scroll momentum still belongs to the Card if a modifier is pressed mid-gesture.
    if (!event.cancelable) { wheelOwner = "native"; return; }
    const zoom = event.ctrlKey || event.metaKey;
    if (!zoom) {
      const wait = event.timeStamp - wheelAt, swiped = startsSwipe(event, wait);
      wheelAt = event.timeStamp;
      const held = wheelOwner !== "native" && wait <= ${WHEEL_LOCK_MS} && !swiped;
      wheelOwner = held ? wheelOwner : cardConsumes(event, Math.abs(event.deltaX) > Math.abs(event.deltaY)) ? "card" : "board";
      if (wheelOwner === "card") return;
    }
    if (!boardInput) return;
    event.preventDefault();
    post({
      type: "desk:wheel", deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
      ctrlKey: Boolean(event.ctrlKey), metaKey: Boolean(event.metaKey), shiftKey: Boolean(event.shiftKey), clientX: event.clientX, clientY: event.clientY,
    });
  }, { passive: false });
  for (const phase of ["start", "change", "end"]) {
    addEventListener("gesture" + phase, (event) => {
      if (!boardInput) return;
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
      const rev = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("rev");
      post({ type: "desk:props-ready", declaration, ...(rev ? { rev } : {}) });
      applyProps(resolved);
    } catch {}
  };
  addEventListener("scroll", reportScroll, { passive: true });
  addEventListener("resize", () => reportAnchors(false), { passive: true });
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== parent || !allowedOrigins.includes(event.origin) || !data) return;
    targetOrigin = event.origin;
    if (data.type === "desk:board-input") boardInput = Boolean(data.on);
    if (data.type === "desk:props" && declaration && data.declaration === declaration) applyProps(data.values);
    if (data.type === "desk:asset" && data.blob) receiveAsset(data.path, data.blob);
    if (data.type === "desk:still") setStill(Boolean(data.on));
    if (data.type === "desk:inspect") {
      if (!data.keep) pinned = null;
      placePin();
      setInspect(Boolean(data.enabled));
    }
    if (data.type === "desk:scroll" && typeof data.dy === "number" && isFinite(data.dy)) {
      // Safari drops the fraction of a pixel, so a slow scroll would stand still. Carry it into the next step.
      const top = scrollRest + data.dy, wanted = window.scrollY + top;
      window.scrollBy({ top, behavior: "instant" });
      const missed = wanted - window.scrollY;
      scrollRest = Math.abs(missed) < 1 ? missed : 0;
      reportScroll();
    }
    const isNamed = typeof data.selector === "string";
    const isPoint = typeof data.x === "number" && typeof data.y === "number";
    if (data.type === "desk:resolve-anchor" && typeof data.requestId === "string" && (isNamed || isPoint)) {
      const target = isNamed ? findWatched(data) : anchorTargetAt(data.x, data.y);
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

export const jsonForScript = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export const bridgeJs = (cardId: CardId, mainOrigin: string, extraParentOrigins: ReadonlyArray<string> = []): string =>
  BRIDGE_TEMPLATE.replace("__CARD_ID__", jsonForScript(cardId)).replace(
    "__ALLOWED_ORIGINS__",
    jsonForScript(allowedParentOrigins(mainOrigin, extraParentOrigins)),
  );

const PALETTE_SHEETS_JSON = jsonForScript(
  Object.fromEntries(PALETTES.map((palette) => [palette, paletteCss(palette)])),
);

export const PALETTE_SWITCH_TEMPLATE = `(() => {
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
