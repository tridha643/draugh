/** postMessage bridge spoken by /s/:id sandbox documents (opaque origin, so `source` identity is the only trust check). */
export type BridgeMessage =
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "open"; readonly href: string }
  | { readonly kind: "copy"; readonly text: string };

const HEIGHT_TYPES = new Set(["desk:height", "resize", "height"]);
const OPEN_TYPES = new Set(["desk:open", "openLink"]);
const COPY_TYPES = new Set(["desk:copy", "copyToClipboard"]);
const MAX_HEIGHT = 20_000;

export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  const type = typeof d.type === "string" ? d.type : "";
  if (HEIGHT_TYPES.has(type) && typeof d.height === "number" && d.height > 0) return { kind: "height", height: Math.min(MAX_HEIGHT, d.height) };
  const href = d.href ?? d.url;
  if (OPEN_TYPES.has(type) && typeof href === "string" && isSafeHref(href)) return { kind: "open", href };
  if (COPY_TYPES.has(type) && typeof d.text === "string") return { kind: "copy", text: d.text };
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
  else void navigator.clipboard?.writeText(msg.text).catch(() => undefined);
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
