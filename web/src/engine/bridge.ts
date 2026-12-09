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
  /** `sendPrompt(text)`: a card script asking to hand `text` to the agent. Untrusted until the human confirms. */
  | { readonly kind: "prompt"; readonly text: string }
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
/** Mirrors the sandbox bridge's `MAX_PROMPT_CHARS`; re-applied here because a card can post raw messages. */
export const MAX_PROMPT_CHARS = 4000;
/** How long a card's prompts stay muted after the human declines one. */
export const PROMPT_MUTE_MS = 30_000;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** A `sendPrompt` text with control characters dropped, trimmed, and capped at `MAX_PROMPT_CHARS`. */
export const cleanPrompt = (text: string): string => text.replace(CONTROL_CHARS, "").trim().slice(0, MAX_PROMPT_CHARS);

/** Sticky-note text of a confirmed prompt; the prefix tells the agent a card script wrote it, not the human. */
export const promptNoteText = (cardTitle: string, text: string): string => `Prompt from card “${cardTitle}” (sendPrompt, confirmed by the human):\n${text}`;

export const promptConfirmText = (cardTitle: string, text: string): string =>
  `Card “${cardTitle}” wants to send this prompt to the agent:\n\n${text}\n\nSend it? Cancel mutes this card's prompts for ${PROMPT_MUTE_MS / 1000}s.`;

export const openLinkConfirmText = (href: string): string => `Open external link in a new tab?\n\n${href}`;

/** Cards whose prompts are muted, mapped to the time the mute lifts. */
export type PromptMutes = Map<string, number>;

export const isPromptMuted = (mutes: PromptMutes, cardId: string, now: number): boolean => (mutes.get(cardId) ?? 0) > now;

export const mutePrompts = (mutes: PromptMutes, cardId: string, now: number): void => {
  mutes.set(cardId, now + PROMPT_MUTE_MS);
};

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

/** Opens only the href the URL parser normalized, so the checked link and the opened link cannot differ. */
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
  if (type === "desk:send-prompt") return parsePrompt(d.text);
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

/** The normalized `http(s)` URL, or null for any other scheme or a malformed string. */
export function externalHref(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export const isSafeHref = (href: string): boolean => externalHref(href) !== null;

/** A card can call `openLink` with no click behind it, so the human sees the destination before a tab opens. */
export function openExternalLink(href: string): void {
  if (window.confirm(openLinkConfirmText(href))) window.open(href, "_blank", "noopener,noreferrer");
}

export function runBridgeMessage(msg: BridgeMessage, onHeight: (h: number) => void): void {
  if (msg.kind === "height") onHeight(msg.height);
  else if (msg.kind === "open") openExternalLink(msg.href);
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
