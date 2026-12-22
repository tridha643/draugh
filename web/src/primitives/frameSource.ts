import type { Palette } from "../../../src/domain/board-values";
import { sandboxUrl } from "../engine/server-sync/cardUrls";
import { withPalette } from "../engine/srcdocPalette";
import type { Card } from "../types";

export function frameSource(card: Card, palette: Palette, previewSha: string | null): { src?: string; srcdoc?: string } {
  return card.srcdoc ? { srcdoc: withPalette(card.srcdoc, palette) } : { src: sandboxUrl(card, palette, previewSha ?? undefined) };
}

export function loadFrameSource(frame: HTMLIFrameElement, source: ReturnType<typeof frameSource>): void {
  if (source.srcdoc !== undefined) frame.srcdoc = source.srcdoc;
  else if (source.src) frame.src = source.src;
}

export function stableCardUrlKey(url: string | undefined): string {
  if (!url) return "";
  const parsed = URL.parse(url, "http://desk.invalid");
  if (!parsed) return url;
  parsed.searchParams.delete("rt");
  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}
