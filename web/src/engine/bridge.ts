import type { MarkElement } from "../types";

/** `desk:element-picked`: the element plus its rect in the iframe's own CSS px. */
export interface PickedElement {
  readonly element: MarkElement;
  readonly rect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** postMessage bridge spoken by /s/:id sandbox documents (opaque origin, so `source` identity is the only trust check). */
export type BridgeMessage =
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "open"; readonly href: string }
  | { readonly kind: "copy"; readonly text: string }
  | ({ readonly kind: "picked" } & PickedElement)
  | { readonly kind: "inspect-cancel" }
  /** Escape pressed inside the card's document while it is not inspecting. */
  | { readonly kind: "escape" };

const HEIGHT_TYPES = new Set(["desk:height", "resize", "height"]);
const OPEN_TYPES = new Set(["desk:open", "openLink"]);
const COPY_TYPES = new Set(["desk:copy", "copyToClipboard"]);
const MAX_HEIGHT = 20_000;

/** Mirrors the server's `MarkTarget.element` caps so a picked element always passes `POST /v1/marks`. */
const ELEMENT_CAPS = { selector: 240, tag: 40, textSnippet: 240, outerHtmlSnippet: 600 } as const;

const capped = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const finite = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function parsePicked(d: Record<string, unknown>): BridgeMessage | null {
  const selector = capped(d.selector, ELEMENT_CAPS.selector);
  if (!selector) return null;
  const r = typeof d.rect === "object" && d.rect !== null ? (d.rect as Record<string, unknown>) : {};
  return {
    kind: "picked",
    element: {
      selector,
      tag: capped(d.tag, ELEMENT_CAPS.tag),
      textSnippet: capped(d.textSnippet, ELEMENT_CAPS.textSnippet),
      outerHtmlSnippet: capped(d.outerHtmlSnippet, ELEMENT_CAPS.outerHtmlSnippet),
    },
    rect: { x: finite(r.x), y: finite(r.y), w: finite(r.w), h: finite(r.h) },
  };
}

export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  const type = typeof d.type === "string" ? d.type : "";
  if (HEIGHT_TYPES.has(type) && typeof d.height === "number" && d.height > 0) return { kind: "height", height: Math.min(MAX_HEIGHT, d.height) };
  const href = d.href ?? d.url;
  if (OPEN_TYPES.has(type) && typeof href === "string" && isSafeHref(href)) return { kind: "open", href };
  if (COPY_TYPES.has(type) && typeof d.text === "string") return { kind: "copy", text: d.text };
  if (type === "desk:element-picked") return parsePicked(d);
  if (type === "desk:inspect-cancel") return { kind: "inspect-cancel" };
  if (type === "desk:escape") return { kind: "escape" };
  return null;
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
