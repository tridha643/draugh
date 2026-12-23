import { useMemo, type CSSProperties, type ReactElement, type RefObject } from "react";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { NavDirection } from "../engine/boardNavigation";
import { boundsToMinimap, type MinimapTransform } from "../engine/minimap";
import { openMarksByCard } from "../engine/openMarks";
import { boundsCenter } from "../engine/planeGeometry";
import type { Board, Card } from "../types";
import type { SwipePeek } from "./useBoardSwipe";
import { useMenuDismiss } from "./useMenuDismiss";

export type MapAim = Card | "board" | null;

const AIM_SLOP_PX = 28;
const LABEL_MIN_PX = 64;

const boxStyle = ({ x, y, w, h }: Bounds): CSSProperties => ({ left: x, top: y, width: w, height: h });

const MISSING: Readonly<Record<NavDirection, string>> = { left: "to the left", right: "to the right", up: "above", down: "below" };

interface PeekProps {
  readonly peek: SwipePeek | null;
  readonly leaving: boolean;
  readonly count: (card: Card) => string;
}

export function MapPeek({ peek, leaving, count }: PeekProps): ReactElement | null {
  if (!peek) return null;
  const { target, direction, willLand } = peek;
  return (
    <span className="phone-map__peek" role="status" data-aimed={willLand || undefined} data-leaving={leaving || undefined}>
      <span className="phone-map__title">{target?.title ?? `No Card ${MISSING[direction]}`}</span>
      {target && <span className="phone-map__count">{count(target)}</span>}
    </span>
  );
}

interface MapPanelProps {
  readonly board: Board;
  readonly layout: MinimapTransform;
  readonly height: number;
  readonly here: Card | null;
  readonly aim: MapAim;
  readonly count: (card: Card) => string;
  readonly onPick: (aim: MapAim) => void;
  readonly rootRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

export function MapPanel({ board, layout, height, here, aim, count, onPick, rootRef, onClose }: MapPanelProps): ReactElement {
  useMenuDismiss(rootRef, onClose);
  const { cards, edges, marks } = board;
  const openNotes = useMemo(() => openMarksByCard(marks), [marks]);
  const centers = new Map(cards.map((card) => [card.id, boundsCenter(boundsToMinimap(layout, card.frame))]));
  const shown = aim === "board" ? null : (aim ?? here);
  return (
    <>
      <div className="phone-map__head">
        <span className="phone-map__title">{shown?.title ?? `${cards.length} Cards`}</span>
        <span className="phone-map__count">{shown && count(shown)}</span>
        <button type="button" className="phone-map__all" data-aimed={aim === "board" || undefined} onClick={() => onPick("board")}>
          Whole Board
        </button>
      </div>
      <div className="phone-map__cards" style={{ height }}>
        <svg aria-hidden="true">
          {edges.map(({ id, from, to }) => {
            const a = centers.get(from);
            const b = centers.get(to);
            return a && b && <line key={id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
          })}
        </svg>
        {cards.map((card) => {
          const box = boundsToMinimap(layout, card.frame);
          const notes = openNotes.get(card.id);
          return (
            <button key={card.id} type="button" className="phone-map__card" aria-label={card.title} aria-current={card === here || undefined} data-map-card={card.id} data-aimed={card === aim || undefined} data-small={box.w < LABEL_MIN_PX || undefined} style={boxStyle(box)} onClick={() => onPick(card)}>
              <span>{card.title}</span>
              {notes && <b aria-label={`${notes} open notes`}>{notes}</b>}
            </button>
          );
        })}
      </div>
    </>
  );
}

function cardUnder(cardsEl: Element, cards: readonly Card[], layout: MinimapTransform, at: Point): Card | null {
  const { left, top } = cardsEl.getBoundingClientRect();
  let best: Card | null = null;
  let bestGap = AIM_SLOP_PX;
  for (const card of cards) {
    const { x, y, w, h } = boundsToMinimap(layout, card.frame);
    const gap = Math.hypot(Math.max(left + x - at.x, 0, at.x - left - x - w), Math.max(top + y - at.y, 0, at.y - top - y - h));
    if (gap < bestGap) [best, bestGap] = [card, gap];
  }
  return best;
}

export function aimUnder(panel: Element, cards: readonly Card[], layout: MinimapTransform, at: Point): MapAim {
  const [allEl, cardsEl] = [".phone-map__all", ".phone-map__cards"].map((selector) => panel.querySelector(selector));
  if (!allEl || !cardsEl) return null;
  const { left, top, bottom } = allEl.getBoundingClientRect();
  const isOnAll = at.x >= left && at.y <= bottom && at.y >= top - AIM_SLOP_PX;
  return isOnAll ? "board" : cardUnder(cardsEl, cards, layout, at);
}
