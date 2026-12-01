import { memo, type ReactElement } from "react";
import { arrowHead, lineagePath } from "../engine/bindings";
import { CORNERS, type Corner, type Guide } from "../engine/interaction";
import type { Bounds, Card, Edge } from "../types";

/** System lineage connectors, drawn under the cards. Stroke widths are divided by zoom to stay hairline. */
export const LineageLayer = memo(function LineageLayer({ cards, edges, z }: { cards: readonly Card[]; edges: readonly Edge[]; z: number }): ReactElement {
  const frames = new Map(cards.map((c) => [c.id, c.frame]));
  return (
    <svg className="layer layer--lineage" aria-hidden="true">
      {edges.map((e) => {
        const a = frames.get(e.from);
        const b = frames.get(e.to);
        if (!a || !b) return null;
        const path = lineagePath(a, b);
        return (
          <g key={e.id} strokeWidth={1.5 / z}>
            <path d={path.d} />
            <path d={arrowHead(path.end, path.c2, 7 / z)} />
          </g>
        );
      })}
    </svg>
  );
});

const HANDLE_PX = 8;

function cornerPoint(b: Bounds, corner: Corner): { x: number; y: number } {
  return { x: corner.endsWith("w") ? b.x : b.x + b.w, y: corner.startsWith("n") ? b.y : b.y + b.h };
}

interface SelectionOverlayProps {
  readonly selected: readonly Card[];
  readonly marquee: Bounds | null;
  readonly guides: readonly Guide[];
  readonly z: number;
  readonly showHandles: boolean;
}

/** Selection outlines, 4-corner resize handles, marquee and snap guides. */
export function SelectionOverlay({ selected, marquee, guides, z, showHandles }: SelectionOverlayProps): ReactElement {
  const hw = HANDLE_PX / z;
  const single = selected.length === 1 ? selected[0] : undefined;
  return (
    <svg className="layer layer--selection" aria-hidden="true" strokeWidth={1 / z}>
      {selected.map((c) => (
        <rect key={c.id} className="sel-outline" x={c.frame.x} y={c.frame.y} width={c.frame.w} height={c.frame.h} rx={3} />
      ))}
      {showHandles &&
        single &&
        CORNERS.map((corner) => {
          const p = cornerPoint(single.frame, corner);
          return (
            <rect
              key={corner}
              className={`sel-handle sel-handle--${corner}`}
              data-handle={corner}
              data-card-id={single.id}
              x={p.x - hw / 2}
              y={p.y - hw / 2}
              width={hw}
              height={hw}
              rx={1.5 / z}
            />
          );
        })}
      {marquee && <rect className="marquee" x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} />}
      {guides.map((g, i) =>
        g.axis === "x" ? (
          <line key={i} className="snap-guide" x1={g.at} x2={g.at} y1={g.from} y2={g.to} />
        ) : (
          <line key={i} className="snap-guide" x1={g.from} x2={g.to} y1={g.at} y2={g.at} />
        ),
      )}
    </svg>
  );
}
