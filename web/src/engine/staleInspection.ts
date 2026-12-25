import type { Palette } from "../../../src/domain/board-values";
import type { Card, MarkElement } from "../types";
import type { PickedElement } from "./bridge";
import type { AnchorRect } from "./elementCaps";

export interface Inspection {
  readonly cardId: string;
  readonly picked: PickedElement;
  readonly w: number;
  readonly h: number;
  readonly palette: Palette;
  readonly measured: { readonly element: MarkElement; readonly rect: AnchorRect; readonly from: AnchorRect } | null;
}

export function staleReason({ picked, w, h, palette }: Inspection, card: Card, mainRev: number | undefined, shownPalette: Palette): string | null {
  const { view } = picked.element;
  if (!view) return "Draugh can’t tell which version this came from.";
  if (view.rev !== card.rev) return `Measured at v${view.rev}. This Card is now v${card.rev}.`;
  if (view.component && view.component.rev !== mainRev) return "The main component changed after you measured.";
  if (w !== card.frame.w || h !== card.frame.h) return "The Card was resized after you measured.";
  if (palette !== shownPalette) return "The theme changed after you measured.";
  return null;
}
