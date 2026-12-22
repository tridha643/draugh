import { sandboxUrl } from "../engine/server-sync/cardUrls";
import type { Card, ImageContent } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { isOpenableImage } from "../primitives/ImageCard";

export type DiveKind = "x-post" | "image" | "frame";
export const diveKindOf = (card: Card): DiveKind => (card.kind === "x-post" ? "x-post" : card.kind === "image" ? "image" : "frame");

export function shareUrlOf(card: Card, kind: DiveKind, image: ImageContent | undefined, palette: Palette, revSha: string | undefined): string {
  const xUrl = kind === "x-post" ? (card.x?.url ?? `https://x.com/i/status/${card.id.replace(/^x-/, "")}`) : undefined;
  const imageUrl = kind === "image" && image && isOpenableImage(image.url) ? image.url : undefined;
  return xUrl ?? imageUrl ?? sandboxUrl(card, palette, revSha);
}
