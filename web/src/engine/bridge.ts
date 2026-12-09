import type { MarkElement } from "../types";

export interface AnchorRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** `desk:element-picked`: the element plus its rect in the iframe's own CSS px. */
export interface PickedElement {
  readonly element: MarkElement;
  readonly rect: AnchorRect;
}

/** `desk:anchor-resolved`: DOM section under a drawn shape's sample point. */
export interface ResolvedAnchor {
  readonly requestId: string;
  readonly selector: string | null;
  readonly textSnippet: string;
  readonly rect: AnchorRect | null;
  readonly scrollTop: number;
}

/** postMessage bridge spoken by /s/:id sandbox documents (opaque origin, so `source` identity is the only trust check). */
export type BridgeMessage =
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "scroll-state"; readonly top: number; readonly max: number }
  | { readonly kind: "open"; readonly href: string }
  | { readonly kind: "copy"; readonly text: string }
  | ({ readonly kind: "picked" } & PickedElement)
  | ({ readonly kind: "anchor-resolved" } & ResolvedAnchor)
  | { readonly kind: "anchor-rects"; readonly scrollTop: number; readonly rects: Readonly<Record<string, AnchorRect | null>> }
  | { readonly kind: "inspect-cancel" }
  /** Escape pressed inside the card's document while it is not inspecting. */
  | { readonly kind: "escape" }
  /** The board-switch shortcut pressed while focus was inside the card: previous (-1) or next (1) board. */
  | { readonly kind: "switch-board"; readonly step: -1 | 1 };

const HEIGHT_TYPES = new Set(["desk:height", "resize", "height"]);
const OPEN_TYPES = new Set(["desk:open", "openLink"]);
const COPY_TYPES = new Set(["desk:copy", "copyToClipboard"]);
const MAX_HEIGHT = 20_000;

/** Mirrors the server's `MarkTarget.element` caps so a picked element always passes `POST /v1/marks`. */
const ELEMENT_CAPS = { selector: 240, tag: 40, textSnippet: 240, outerHtmlSnippet: 600 } as const;

const capped = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const finite = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Mirrors the server's `MarkElement.styles` caps: at most 24 entries, keys up to 40 chars, values up to 160. */
const STYLE_CAPS = { entries: 24, key: 40, value: 160 } as const;

/** Computed styles within the server caps (string values only, over-long keys dropped), or undefined when none. */
export function cappedStyles(v: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const entries = Object.entries(v)
    .filter((e): e is [string, string] => typeof e[1] === "string" && e[0].length <= STYLE_CAPS.key)
    .slice(0, STYLE_CAPS.entries)
    .map(([k, value]) => [k, value.slice(0, STYLE_CAPS.value)] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** `{ x, y, w, h }` with non-finite parts zeroed. */
export function toRect(v: unknown): PickedElement["rect"] {
  const r = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  return { x: finite(r.x), y: finite(r.y), w: finite(r.w), h: finite(r.h) };
}

function parsePicked(d: Record<string, unknown>): BridgeMessage | null {
  const selector = capped(d.selector, ELEMENT_CAPS.selector);
  if (!selector) return null;
  const rect = toRect(d.rect);
  const styles = cappedStyles(d.styles);
  return {
    kind: "picked",
    element: {
      selector,
      tag: capped(d.tag, ELEMENT_CAPS.tag),
      textSnippet: capped(d.textSnippet, ELEMENT_CAPS.textSnippet),
      outerHtmlSnippet: capped(d.outerHtmlSnippet, ELEMENT_CAPS.outerHtmlSnippet),
      ...(styles ? { styles } : {}),
      rect,
    },
    rect,
  };
}

function parseAnchorResolved(d: Record<string, unknown>): BridgeMessage | null {
  if (typeof d.requestId !== "string" || !d.requestId) return null;
  const selector = typeof d.selector === "string" && d.selector ? capped(d.selector, ELEMENT_CAPS.selector) : null;
  const rect = selector && typeof d.rect === "object" && d.rect !== null ? toRect(d.rect) : null;
  return {
    kind: "anchor-resolved",
    requestId: d.requestId,
    selector,
    textSnippet: capped(d.textSnippet, 160),
    rect,
    scrollTop: Math.max(0, finite(d.scrollTop)),
  };
}

function parseAnchorRects(d: Record<string, unknown>): BridgeMessage | null {
  if (typeof d.rects !== "object" || d.rects === null) return null;
  const out: Record<string, AnchorRect | null> = {};
  for (const [k, v] of Object.entries(d.rects as Record<string, unknown>)) {
    out[k] = typeof v === "object" && v !== null ? toRect(v) : null;
  }
  return { kind: "anchor-rects", scrollTop: Math.max(0, finite(d.scrollTop)), rects: out };
}

export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  const type = typeof d.type === "string" ? d.type : "";
  if (HEIGHT_TYPES.has(type) && typeof d.height === "number" && d.height > 0) return { kind: "height", height: Math.min(MAX_HEIGHT, d.height) };
  if (type === "desk:scroll-state" && typeof d.top === "number" && Number.isFinite(d.top) && typeof d.max === "number" && Number.isFinite(d.max)) {
    return { kind: "scroll-state", top: Math.max(0, d.top), max: Math.max(0, d.max) };
  }
  const href = d.href ?? d.url;
  if (OPEN_TYPES.has(type) && typeof href === "string" && isSafeHref(href)) return { kind: "open", href };
  if (COPY_TYPES.has(type) && typeof d.text === "string") return { kind: "copy", text: d.text };
  if (type === "desk:element-picked") return parsePicked(d);
  if (type === "desk:anchor-resolved") return parseAnchorResolved(d);
  if (type === "desk:anchor-rects") return parseAnchorRects(d);
  if (type === "desk:inspect-cancel") return { kind: "inspect-cancel" };
  if (type === "desk:escape") return { kind: "escape" };
  if (type === "desk:switch-board" && (d.step === -1 || d.step === 1)) return { kind: "switch-board", step: d.step };
  return null;
}

/** True when `source` is the window of an iframe on this page (a live card or a Deep Dive stage). */
export function isOwnFrameSource(source: MessageEventSource | null, frames: Iterable<HTMLIFrameElement>): boolean {
  if (source === null) return false;
  for (const frame of frames) if (frame.contentWindow === source) return true;
  return false;
}

export function isSafeHref(href: string): boolean {
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function runBridgeMessage(msg: BridgeMessage, onHeight: (h: number) => void): void {
  if (msg.kind === "height") onHeight(msg.height);
  else if (msg.kind === "open") window.open(msg.href, "_blank", "noopener,noreferrer");
  else if (msg.kind === "copy") void navigator.clipboard?.writeText(msg.text).catch(() => undefined);
}

/** Node.moveBefore (Chrome 133+) moves a connected node without resetting iframe state; insertBefore reloads it. */
export function supportsMoveBefore(): boolean {
  return typeof Element !== "undefined" && typeof (Element.prototype as { moveBefore?: unknown }).moveBefore === "function";
}

export function moveNodePreserving(parent: Element, node: Node, before: Node | null): void {
  const p = parent as Element & { moveBefore?: (node: Node, child: Node | null) => void };
  if (supportsMoveBefore() && p.moveBefore && parent.isConnected && node.isConnected) p.moveBefore(node, before);
  else parent.insertBefore(node, before);
}
