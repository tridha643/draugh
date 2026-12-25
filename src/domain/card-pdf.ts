import type { CardKind } from "./board-values.ts";

export const MAX_PDF_CARDS = 12;
const MAX_SIDE = 4096;

export const pdfCardIssue = (card: {
  readonly id: string;
  readonly kind: CardKind;
  readonly frame: { readonly w: number; readonly h: number };
  readonly component?: string | undefined;
}): string | undefined => {
  if (card.kind === "shader" || card.component)
    return `Remove ${card.id} from the selection. PDF export doesn’t support shaders or component instances.`;
  if (Math.max(card.frame.w, card.frame.h) > MAX_SIDE)
    return `Resize ${card.id} to at most ${MAX_SIDE} px on each side.`;
  return undefined;
};
