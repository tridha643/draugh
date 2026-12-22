import { useMemo, type ReactElement } from "react";
import { boxTransform } from "../engine/diveInk";
import { watchListsByCard } from "../engine/sectionAnchor";
import { resolveShapeForDeepDive, type CardAnchorLayout } from "../engine/anchoredInk";
import type { Card, InkShape } from "../types";
import { currentCardScrollTop } from "../primitives/liveCardFrames";
import { InkShapeView } from "../primitives/InkShapeView";
import type { DiveImageLayout } from "./DiveImageStage";

export function useAnchoredInk({
  anchoredInk,
  card,
  isImage,
  borrowedStage,
  anchorLayout,
  ownAnchorLayout,
}: {
  readonly anchoredInk: readonly InkShape[] | undefined;
  readonly card: Card;
  readonly isImage: boolean;
  readonly borrowedStage: boolean;
  readonly anchorLayout: CardAnchorLayout | undefined;
  readonly ownAnchorLayout: CardAnchorLayout | undefined;
}) {
  const watchedAnchors = useMemo(() => (anchoredInk ? watchListsByCard(anchoredInk).get(card.id) ?? [] : []), [anchoredInk, card.id]);
  const activeAnchorLayout = borrowedStage ? (anchorLayout ?? { scrollTop: currentCardScrollTop(card.id), rects: {} }) : ownAnchorLayout;
  const resolvedDiveInk = useMemo(() => {
    if (!anchoredInk || anchoredInk.length === 0) return [];
    const out: InkShape[] = [];
    for (const s of anchoredInk) {
      if (s.cardId !== card.id) continue;
      const resolved = resolveShapeForDeepDive(s, activeAnchorLayout);
      if (resolved) out.push(resolved);
    }
    return out;
  }, [anchoredInk, card.id, activeAnchorLayout]);
  const imageInk = useMemo(() => (isImage && anchoredInk ? anchoredInk.filter((s) => s.cardId === card.id) : []), [anchoredInk, card.id, isImage]);
  return { watchedAnchors, resolvedDiveInk, imageInk };
}
export type AnchoredInk = ReturnType<typeof useAnchoredInk>;

export function AnchoredInkLayers({ ink, imageLayout }: { readonly ink: AnchoredInk; readonly imageLayout: DiveImageLayout | null }): ReactElement {
  const { resolvedDiveInk, imageInk } = ink;
  return (
    <>
      {resolvedDiveInk.length > 0 && (
        <svg className="dive-anchored-ink" aria-hidden="true">
          {resolvedDiveInk.map((s) => (
            <InkShapeView key={s.id} shape={s} />
          ))}
        </svg>
      )}
      {imageLayout && imageInk.length > 0 && (
        <svg className="dive-anchored-ink" aria-hidden="true">
          <g transform={boxTransform(imageLayout.to, imageLayout.from)}>
            {imageInk.map((s) => (
              <InkShapeView key={s.id} shape={s} />
            ))}
          </g>
        </svg>
      )}
    </>
  );
}
