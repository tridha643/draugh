import { apiBase } from "../host";
import type { MarkElement } from "../types";
import { parseCardProps, type CardProps } from "../../../src/domain/card-props";
import { type ForwardedGesture, type ForwardedKey, type ForwardedWheel, parseForwardedGesture, parseForwardedKey, parseForwardedWheel } from "./forwardedInput";
import { isObj } from "./loose";
import { cleanPrompt } from "./cardPrompts";
import { writeClipboard } from "./clipboard";
import { SAFE_ASSET_PATH_RE, externalHref, openExternalLink } from "./safeLinks";
import { type AnchorRect, SERVER_ELEMENT_CAPS, cappedText, finiteOrZero, cappedStyles, toRect } from "./elementCaps";

export interface PickedElement {
  readonly element: MarkElement;
  readonly rect: AnchorRect;
  readonly page?: AnchorRect;
  readonly from?: { readonly selector: string; readonly rect: AnchorRect };
}

export interface ResolvedAnchor {
  readonly requestId: string;
  readonly selector: string | null;
  readonly textSnippet: string;
  readonly rect: AnchorRect | null;
  readonly scrollTop: number;
}

export interface PageProps {
  readonly declaration: string;
  readonly spec: CardProps;
  readonly rev: string | undefined;
}

export type BridgeMessage =
  | ({ readonly kind: "props-ready" } & PageProps)
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "scroll-state"; readonly top: number; readonly max: number }
  | { readonly kind: "open"; readonly href: string }
  | { readonly kind: "copy"; readonly text: string }
  | { readonly kind: "asset"; readonly path: string }
  | { readonly kind: "prompt"; readonly text: string }
  | ({ readonly kind: "picked" } & PickedElement)
  | ({ readonly kind: "anchor-resolved" } & ResolvedAnchor)
  | { readonly kind: "anchor-rects"; readonly scrollTop: number; readonly rects: Readonly<Record<string, AnchorRect | null>> }
  | { readonly kind: "layers"; readonly needed: boolean }
  | { readonly kind: "inspect-cancel" }
  | { readonly kind: "escape" }
  | { readonly kind: "switch-board"; readonly step: -1 | 1 }
  | ({ readonly kind: "wheel" } & ForwardedWheel)
  | ({ readonly kind: "gesture" } & ForwardedGesture)
  | ({ readonly kind: "key" } & ForwardedKey);

const HEIGHT_TYPES = new Set(["desk:height", "resize", "height"]);
const OPEN_TYPES = new Set(["desk:open", "openLink"]);
const COPY_TYPES = new Set(["desk:copy", "copyToClipboard"]);
const MAX_HEIGHT = 20_000;

function parsePicked(d: Record<string, unknown>): BridgeMessage | null {
  const selector = cappedText(d.selector, SERVER_ELEMENT_CAPS.selector);
  if (!selector) return null;
  const rect = toRect(d.rect);
  const styles = cappedStyles(d.styles);
  return {
    kind: "picked",
    element: {
      selector,
      tag: cappedText(d.tag, SERVER_ELEMENT_CAPS.tag),
      textSnippet: cappedText(d.textSnippet, SERVER_ELEMENT_CAPS.textSnippet),
      outerHtmlSnippet: cappedText(d.outerHtmlSnippet, SERVER_ELEMENT_CAPS.outerHtmlSnippet),
      ...(styles ? { styles } : {}),
      rect,
    },
    rect,
    ...(isObj(d.page) ? { page: toRect(d.page) } : {}),
    ...(isObj(d.from) ? { from: { selector: cappedText(d.from.selector, SERVER_ELEMENT_CAPS.selector), rect: toRect(d.from.rect) } } : {}),
  };
}

function parseAnchorResolved(d: Record<string, unknown>): BridgeMessage | null {
  if (typeof d.requestId !== "string" || !d.requestId) return null;
  const selector = typeof d.selector === "string" && d.selector ? cappedText(d.selector, SERVER_ELEMENT_CAPS.selector) : null;
  const rect = selector && isObj(d.rect) ? toRect(d.rect) : null;
  return {
    kind: "anchor-resolved",
    requestId: d.requestId,
    selector,
    textSnippet: cappedText(d.textSnippet, 160),
    rect,
    scrollTop: Math.max(0, finiteOrZero(d.scrollTop)),
  };
}

function parseAnchorRects(d: Record<string, unknown>): BridgeMessage | null {
  if (!isObj(d.rects)) return null;
  const out: Record<string, AnchorRect | null> = {};
  for (const [k, v] of Object.entries(d.rects)) {
    out[k] = isObj(v) ? toRect(v) : null;
  }
  return { kind: "anchor-rects", scrollTop: Math.max(0, finiteOrZero(d.scrollTop)), rects: out };
}

function parseOpen(raw: unknown): BridgeMessage | null {
  const href = typeof raw === "string" ? externalHref(raw) : null;
  return href === null ? null : { kind: "open", href };
}

function parsePrompt(raw: unknown): BridgeMessage | null {
  const text = typeof raw === "string" ? cleanPrompt(raw) : "";
  return text ? { kind: "prompt", text } : null;
}

export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  const type = typeof d.type === "string" ? d.type : "";
  if (HEIGHT_TYPES.has(type) && typeof d.height === "number" && d.height > 0) return { kind: "height", height: Math.min(MAX_HEIGHT, d.height) };
  if (type === "desk:scroll-state" && typeof d.top === "number" && Number.isFinite(d.top) && typeof d.max === "number" && Number.isFinite(d.max)) {
    return { kind: "scroll-state", top: Math.max(0, d.top), max: Math.max(0, d.max) };
  }
  if (OPEN_TYPES.has(type)) return parseOpen(d.href ?? d.url);
  if (COPY_TYPES.has(type) && typeof d.text === "string") return { kind: "copy", text: d.text };
  if (type === "desk:asset" && typeof d.path === "string" && SAFE_ASSET_PATH_RE.test(d.path)) return { kind: "asset", path: d.path };
  if (type === "desk:send-prompt") return parsePrompt(d.text);
  if (type === "desk:props-ready" && typeof d.declaration === "string") {
    const spec = parseCardProps(d.declaration);
    return spec ? { kind: "props-ready", declaration: d.declaration, spec, rev: typeof d.rev === "string" ? d.rev : undefined } : null;
  }
  if (type === "desk:element-picked") return parsePicked(d);
  if (type === "desk:anchor-resolved") return parseAnchorResolved(d);
  if (type === "desk:anchor-rects") return parseAnchorRects(d);
  if (type === "desk:layers" && typeof d.needed === "boolean") return { kind: "layers", needed: d.needed };
  if (type === "desk:inspect-cancel") return { kind: "inspect-cancel" };
  if (type === "desk:escape") return { kind: "escape" };
  if (type === "desk:switch-board" && (d.step === -1 || d.step === 1)) return { kind: "switch-board", step: d.step };
  if (type === "desk:wheel") return parseForwardedWheel(d);
  if (type === "desk:gesture") return parseForwardedGesture(d);
  if (type === "desk:key") return parseForwardedKey(d);
  return null;
}

export function runBridgeMessage(msg: BridgeMessage, frame: HTMLIFrameElement | null, onHeight: (h: number) => void): void {
  if (msg.kind === "height") onHeight(msg.height);
  else if (msg.kind === "open") openExternalLink(msg.href);
  else if (msg.kind === "copy") void writeClipboard(msg.text, frame);
}

export async function sendCardAsset(card: Window | null, path: string): Promise<void> {
  const res = await fetch(`${apiBase()}${path}`).catch(() => null);
  if (!res?.ok || !/^(?:image\/|video\/|text\/plain)/.test(res.headers.get("content-type") ?? "")) return;
  card?.postMessage({ type: "desk:asset", path, blob: await res.blob() }, "*");
}
