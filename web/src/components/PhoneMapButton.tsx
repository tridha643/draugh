import { useMemo, type MouseEvent, type ReactElement } from "react";
import type { Bounds } from "../../../src/domain/geo";
import { TICKS_ON_SWITCH } from "../engine/haptics";
import { boundsToMinimap, minimapTransform } from "../engine/minimap";
import type { Card } from "../types";

const GLYPH = { w: 26, h: 20 };

const boxPath = ({ x, y, w, h }: Bounds): string => `M${x} ${y}h${Math.max(w - 1, 1.5)}v${Math.max(h - 1, 1.5)}h${-Math.max(w - 1, 1.5)}z`;

interface MapButtonProps {
  readonly cards: readonly Card[];
  readonly bounds: Bounds;
  readonly here: Card | null;
  readonly isOpen: boolean;
  readonly isHeld: boolean;
  readonly onTap: (event: MouseEvent) => void;
}

export function MapButton({ cards, bounds, here, isOpen, isHeld, onTap }: MapButtonProps): ReactElement {
  const glyph = useMemo(() => minimapTransform(bounds, GLYPH, 0), [bounds]);
  const glyphPath = useMemo(() => cards.map((card) => boxPath(boundsToMinimap(glyph, card.frame))).join(""), [cards, glyph]);
  const hasMap = cards.length > 1;
  const spoken = { "aria-label": hasMap ? "Board map" : "Fit board", "aria-expanded": hasMap ? isOpen : undefined };
  return (
    <>
      <button type="button" className="icon-btn flick-btn" {...(TICKS_ON_SWITCH ? { "aria-hidden": true, tabIndex: -1 } : spoken)} data-held={isHeld || undefined} onClick={onTap}>
        <svg className="phone-map__glyph" viewBox={`0 0 ${GLYPH.w} ${GLYPH.h}`} aria-hidden="true">
          <path d={glyphPath} />
          {here && <path d={boxPath(boundsToMinimap(glyph, here.frame))} data-here="" />}
        </svg>
      </button>
      {TICKS_ON_SWITCH && <input {...{ switch: "" }} type="checkbox" role="button" {...spoken} className="phone-map__tick" onClick={onTap} />}
    </>
  );
}
