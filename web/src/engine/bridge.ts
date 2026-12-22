import { apiBase } from "../host";
import type { MarkElement } from "../types";
import { parseCardProps, type CardProps } from "./cardProps";
import { zoomShortcut } from "./shortcuts";
import { isObj } from "./loose";
import { cleanPrompt } from "./cardPrompts";
import { SAFE_ASSET_PATH_RE, externalHref, openExternalLink } from "./safeLinks";
import { type AnchorRect, SERVER_ELEMENT_CAPS, cappedText, finiteOrZero, cappedStyles, toRect } from "./elementCaps";

export interface PickedElement {
  readonly element: MarkElement;
  readonly rect: AnchorRect;
}

export interface ResolvedAnchor {
  readonly requestId: string;
  readonly selector: string | null;
  readonly textSnippet: string;
  readonly rect: AnchorRect | null;
  readonly scrollTop: number;
}

export type BridgeMessage =
  | { readonly kind: "props-ready"; readonly declaration: string; readonly spec: CardProps }
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "scroll-state"; readonly top: number; readonly max: number }
  | { readonly kind: "open"; readonly href: string }
  | { readonly kind: "copy"; readonly text: string }
  | { readonly kind: "asset"; readonly path: string }
  | { readonly kind: "prompt"; readonly text: string }
  | ({ readonly kind: "picked" } & PickedElement)
  | ({ readonly kind: "anchor-resolved" } & ResolvedAnchor)
  | { readonly kind: "anchor-rects"; readonly scrollTop: number; readonly rects: Readonly<Record<string, AnchorRect | null>> }
  | { readonly kind: "inspect-cancel" }
  | { readonly kind: "escape" }
  | { readonly kind: "switch-board"; readonly step: -1 | 1 }
  | ({ readonly kind: "wheel" } & ForwardedWheel)
  | { readonly kind: "gesture"; readonly phase: "start" | "change" | "end"; readonly scale: number; readonly clientX: number; readonly clientY: number }
  | ({ readonly kind: "key" } & ForwardedKey);

export interface ForwardedWheel {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly clientX: number;
  readonly clientY: number;
}

export interface ForwardedKey {
  readonly phase: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export function isForwardedShortcut(k: ForwardedKey): boolean {
  const mod = k.metaKey || k.ctrlKey;
  if (k.code === "Space") return !mod && !k.altKey;
  if (k.phase === "up") return false;
  if (mod && !k.altKey) return zoomShortcut(k) !== null || k.key.toLowerCase() === "k";
  if (mod || k.altKey) return false;
  return (k.shiftKey && k.code === "Digit1") || k.key === "?";
}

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
    return spec ? { kind: "props-ready", declaration: d.declaration, spec } : null;
  }
  if (type === "desk:element-picked") return parsePicked(d);
  if (type === "desk:anchor-resolved") return parseAnchorResolved(d);
  if (type === "desk:anchor-rects") return parseAnchorRects(d);
  if (type === "desk:inspect-cancel") return { kind: "inspect-cancel" };
  if (type === "desk:escape") return { kind: "escape" };
  if (type === "desk:switch-board" && (d.step === -1 || d.step === 1)) return { kind: "switch-board", step: d.step };
  if (type === "desk:wheel") return parseWheel(d);
  if (type === "desk:gesture") return parseGesture(d);
  if (type === "desk:key") return parseKey(d);
  return null;
}

const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseWheel(d: Record<string, unknown>): BridgeMessage | null {
  const { deltaX, deltaY, deltaMode, clientX, clientY } = d;
  if (!isFiniteNum(deltaX) || !isFiniteNum(deltaY) || !isFiniteNum(clientX) || !isFiniteNum(clientY)) return null;
  const mode = deltaMode === 1 || deltaMode === 2 ? deltaMode : 0;
  return { kind: "wheel", deltaX, deltaY, deltaMode: mode, ctrlKey: d.ctrlKey === true, metaKey: d.metaKey === true, shiftKey: d.shiftKey === true, clientX, clientY };
}

function parseGesture(d: Record<string, unknown>): BridgeMessage | null {
  const { phase, scale, clientX, clientY } = d;
  if (phase !== "start" && phase !== "change" && phase !== "end") return null;
  if (!isFiniteNum(scale) || scale <= 0 || !isFiniteNum(clientX) || !isFiniteNum(clientY)) return null;
  return { kind: "gesture", phase, scale, clientX, clientY };
}

function parseKey(d: Record<string, unknown>): BridgeMessage | null {
  if ((d.phase !== "down" && d.phase !== "up") || typeof d.key !== "string" || typeof d.code !== "string") return null;
  const key: ForwardedKey = { phase: d.phase, key: d.key, code: d.code, metaKey: d.metaKey === true, ctrlKey: d.ctrlKey === true, shiftKey: d.shiftKey === true, altKey: d.altKey === true };
  return isForwardedShortcut(key) ? { kind: "key", ...key } : null;
}

export function runBridgeMessage(msg: BridgeMessage, onHeight: (h: number) => void): void {
  if (msg.kind === "height") onHeight(msg.height);
  else if (msg.kind === "open") openExternalLink(msg.href);
  else if (msg.kind === "copy") void navigator.clipboard?.writeText(msg.text).catch(() => undefined);
}

export async function sendCardAsset(card: Window | null, path: string): Promise<void> {
  const res = await fetch(`${apiBase()}${path}`).catch(() => null);
  if (!res?.ok || !/^(?:image|video)\//.test(res.headers.get("content-type") ?? "")) return;
  card?.postMessage({ type: "desk:asset", path, blob: await res.blob() }, "*");
}
