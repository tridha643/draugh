import { apiBase } from "../host";
import type { MarkElement } from "../types";
import { parseCardProps, type CardProps } from "./cardProps";
import { isObj } from "./loose";

export interface AnchorRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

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

const ZOOM_KEYS = new Set(["+", "=", "-", "_", "0"]);
const ZOOM_CODES = new Set(["Equal", "Minus", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0"]);

export function isForwardedShortcut(k: ForwardedKey): boolean {
  const mod = k.metaKey || k.ctrlKey;
  if (k.code === "Space") return !mod && !k.altKey;
  if (k.phase === "up") return false;
  if (mod && !k.altKey) return ZOOM_KEYS.has(k.key) || ZOOM_CODES.has(k.code) || k.key.toLowerCase() === "k";
  if (mod || k.altKey) return false;
  return (k.shiftKey && k.code === "Digit1") || k.key === "?";
}

const HEIGHT_TYPES = new Set(["desk:height", "resize", "height"]);
const OPEN_TYPES = new Set(["desk:open", "openLink"]);
const COPY_TYPES = new Set(["desk:copy", "copyToClipboard"]);
const MAX_HEIGHT = 20_000;
export const MAX_PROMPT_CHARS = 4000;
export const PROMPT_MUTE_MS = 30_000;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export const cleanPrompt = (text: string): string => text.replace(CONTROL_CHARS, "").trim().slice(0, MAX_PROMPT_CHARS);

export const promptNoteText = (cardTitle: string, text: string): string => `Prompt from card “${cardTitle}” (sendPrompt, confirmed by the human):\n${text}`;

export const promptConfirmText = (cardTitle: string, text: string): string =>
  `Card “${cardTitle}” wants to send this prompt to the agent:\n\n${text}\n\nSend it? Cancel mutes this card's prompts for ${PROMPT_MUTE_MS / 1000}s.`;

export const openLinkConfirmText = (href: string): string => `Open external link in a new tab?\n\n${href}`;

export type PromptMutes = Map<string, number>;

export const isPromptMuted = (mutes: PromptMutes, cardId: string, now: number): boolean => (mutes.get(cardId) ?? 0) > now;

export const mutePrompts = (mutes: PromptMutes, cardId: string, now: number): void => {
  mutes.set(cardId, now + PROMPT_MUTE_MS);
};

const SERVER_ELEMENT_CAPS = { selector: 240, tag: 40, textSnippet: 240, outerHtmlSnippet: 600 } as const;

const capped = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const finite = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

const SERVER_STYLE_CAPS = { entries: 24, key: 40, value: 160 } as const;

export function cappedStyles(v: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const entries = Object.entries(v)
    .filter((e): e is [string, string] => typeof e[1] === "string" && e[0].length <= SERVER_STYLE_CAPS.key)
    .slice(0, SERVER_STYLE_CAPS.entries)
    .map(([k, value]) => [k, value.slice(0, SERVER_STYLE_CAPS.value)] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function toRect(v: unknown): PickedElement["rect"] {
  const r = isObj(v) ? v : {};
  return { x: finite(r.x), y: finite(r.y), w: finite(r.w), h: finite(r.h) };
}

function parsePicked(d: Record<string, unknown>): BridgeMessage | null {
  const selector = capped(d.selector, SERVER_ELEMENT_CAPS.selector);
  if (!selector) return null;
  const rect = toRect(d.rect);
  const styles = cappedStyles(d.styles);
  return {
    kind: "picked",
    element: {
      selector,
      tag: capped(d.tag, SERVER_ELEMENT_CAPS.tag),
      textSnippet: capped(d.textSnippet, SERVER_ELEMENT_CAPS.textSnippet),
      outerHtmlSnippet: capped(d.outerHtmlSnippet, SERVER_ELEMENT_CAPS.outerHtmlSnippet),
      ...(styles ? { styles } : {}),
      rect,
    },
    rect,
  };
}

function parseAnchorResolved(d: Record<string, unknown>): BridgeMessage | null {
  if (typeof d.requestId !== "string" || !d.requestId) return null;
  const selector = typeof d.selector === "string" && d.selector ? capped(d.selector, SERVER_ELEMENT_CAPS.selector) : null;
  const rect = selector && isObj(d.rect) ? toRect(d.rect) : null;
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
  if (!isObj(d.rects)) return null;
  const out: Record<string, AnchorRect | null> = {};
  for (const [k, v] of Object.entries(d.rects)) {
    out[k] = isObj(v) ? toRect(v) : null;
  }
  return { kind: "anchor-rects", scrollTop: Math.max(0, finite(d.scrollTop)), rects: out };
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

export function isOpaqueSandboxFrame(frame: HTMLIFrameElement): boolean {
  const sandbox = frame.getAttribute("sandbox");
  if (sandbox === null) return false;
  return !sandbox.toLowerCase().split(/\s+/).includes("allow-same-origin");
}

export function frameExpectedOrigin(frame: HTMLIFrameElement, configuredSandboxOrigin: string): string | null {
  const src = frame.getAttribute("src");
  if (src) {
    try {
      const origin = new URL(src, typeof location !== "undefined" ? location.href : undefined).origin;
      if (origin === "null") return null;
      return configuredSandboxOrigin !== "" && origin !== configuredSandboxOrigin ? null : origin;
    } catch {
      return null;
    }
  }
  return frame.hasAttribute("srcdoc") ? "null" : null;
}

export function isTrustedBridgeOrigin(origin: string, expectedSandboxOrigin: string, opaqueSandbox = false): boolean {
  if (origin === "") return false;
  if (expectedSandboxOrigin !== "" && origin === expectedSandboxOrigin) return true;
  return opaqueSandbox && origin === "null";
}

export function findSourceFrame(source: MessageEventSource | null, frames: Iterable<HTMLIFrameElement>): HTMLIFrameElement | null {
  if (source === null) return null;
  for (const frame of frames) if (frame.contentWindow === source) return frame;
  return null;
}

export function findTrustedSourceFrame(
  event: Pick<MessageEvent, "source" | "origin">,
  frames: Iterable<HTMLIFrameElement>,
  configuredSandboxOrigin: string,
): HTMLIFrameElement | null {
  const frame = findSourceFrame(event.source, frames);
  if (frame === null) return null;
  const expected = frameExpectedOrigin(frame, configuredSandboxOrigin);
  if (expected === null) return null;
  return isTrustedBridgeOrigin(event.origin, expected === "null" ? "" : expected, isOpaqueSandboxFrame(frame)) ? frame : null;
}

export const isTrustedBridgeEvent = (
  event: Pick<MessageEvent, "source" | "origin">,
  frame: HTMLIFrameElement | null,
  configuredSandboxOrigin: string,
): boolean => (frame === null ? false : findTrustedSourceFrame(event, [frame], configuredSandboxOrigin) !== null);

const SAFE_ASSET_PATH_RE = /^\/a\/[a-z0-9][a-z0-9_.-]{0,136}$/i;

export function externalHref(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export const isSafeHref = (href: string): boolean => externalHref(href) !== null;

export const isSafeMediaUrl = (url: string): boolean => SAFE_ASSET_PATH_RE.test(url) || isSafeHref(url);

export function openExternalLink(href: string): void {
  if (window.confirm(openLinkConfirmText(href))) window.open(href, "_blank", "noopener,noreferrer");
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

export function supportsMoveBefore(): boolean {
  return typeof Element !== "undefined" && typeof (Element.prototype as { moveBefore?: unknown }).moveBefore === "function";
}

export function moveNodePreserving(parent: Element, node: Node, before: Node | null): void {
  const p = parent as Element & { moveBefore?: (node: Node, child: Node | null) => void };
  if (supportsMoveBefore() && p.moveBefore && parent.isConnected && node.isConnected) p.moveBefore(node, before);
  else parent.insertBefore(node, before);
}
