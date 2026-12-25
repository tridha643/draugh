import { sandboxUrl } from "../engine/server-sync/cardUrls";
import type { Card, ImageContent } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import { isOpenableImage } from "../primitives/ImageCard";

export type DiveKind = "image" | "frame";
export const diveKindOf = (card: Card): DiveKind => card.kind === "image" ? "image" : "frame";

export function shareUrlOf(card: Card, kind: DiveKind, image: ImageContent | null | undefined, palette: Palette, revSha: string | undefined): string {
  const imageUrl = kind === "image" && image && isOpenableImage(image.url) ? image.url : undefined;
  return imageUrl ?? sandboxUrl(card, palette, revSha);
}
