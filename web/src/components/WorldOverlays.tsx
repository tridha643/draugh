import { forwardRef, memo, useImperativeHandle, useMemo, useRef, type ReactElement } from "react";
import { arrowHead, lineagePath } from "../engine/bindings";
import type { Guide } from "../engine/interaction";
import type { Bounds, Card, Edge, Point } from "../types";

/** System lineage connectors, drawn under the cards. Stroke widths are divided by zoom to stay hairline. */
export const LineageLayer = memo(function LineageLayer({
  cards,
  edges,
  z,
  selectedId = null,
}: {
  cards: readonly Card[];
  edges: readonly Edge[];
  z: number;
  selectedId?: string | null;
}): ReactElement {
  const frames = useMemo(() => new Map(cards.map((c) => [c.id, c.frame])), [cards]);
  const strokeW = 1.5 / z;
  const headSize = 7 / z;
  return (
    <svg className="layer layer--lineage" aria-hidden="true">
      {edges.map((e) => {
        const a = frames.get(e.from);
        const b = frames.get(e.to);
        if (!a || !b) return null;
        const path = lineagePath(a, b);
        return (
          <g key={e.id} data-edge-id={e.id} data-selected={e.id === selectedId || undefined} strokeWidth={e.id === selectedId ? strokeW * 1.6 : strokeW}>
            <path data-edge-shaft="" d={path.d} />
            <path data-edge-arrow="" d={arrowHead(path.end, path.c2, headSize)} />
          </g>
        );
      })}
    </svg>
  );
});

const PORT_PX = 7;

/** N / E / S / W connector ports on the card under the Arrow tool; the `active` card is the drop target. */
export const ConnectorPorts = memo(function ConnectorPorts({ frame, z, active }: { frame: Bounds | null; z: number; active: boolean }): ReactElement | null {
  if (!frame) return null;
  const r = PORT_PX / z / 2;
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  const ports = [
    [cx, frame.y],
    [frame.x + frame.w, cy],
    [cx, frame.y + frame.h],
    [frame.x, cy],
  ] as const;
  return (
    <svg className="layer layer--ports" data-connect-target={active || undefined} aria-hidden="true" strokeWidth={1 / z}>
      <rect className="port-outline" x={frame.x} y={frame.y} width={frame.w} height={frame.h} rx={3} />
      {ports.map(([x, y], i) => (
        <circle key={i} className="port" cx={x} cy={y} r={r} />
      ))}
    </svg>
  );
});

export interface SelectionOverlayHandle {
  setDragOffset(dx: number, dy: number, active: boolean): void;
  setGuides(guides: readonly Guide[]): void;
  setMarquee(rect: Bounds | null): void;
  setLasso(points: readonly Point[] | null): void;
  setFramePreview(rect: Bounds | null): void;
}

function setRect(el: SVGRectElement | null, rect: Bounds | null): void {
  if (!el) return;
  if (!rect) {
    if (el.style.display !== "none") el.style.display = "none";
    return;
  }
  el.style.display = "";
  el.setAttribute("x", String(rect.x));
  el.setAttribute("y", String(rect.y));
  el.setAttribute("width", String(rect.w));
  el.setAttribute("height", String(rect.h));
}

interface SelectionOverlayProps {
  readonly selected: readonly Card[];
  readonly z: number;
  /** Bounds of lasso-selected ink, drawn as dashed boxes. */
  readonly inkBounds: readonly Bounds[];
}

/** Selection outlines, marquee, lasso and snap guides with zero-React-re-render drag fast path; resizing lives in the RiggingBox. */
export const SelectionOverlay = memo(
  forwardRef<SelectionOverlayHandle, SelectionOverlayProps>(function SelectionOverlay({ selected, z, inkBounds }, ref): ReactElement {
    const svgRef = useRef<SVGSVGElement>(null);
    const outlinesRef = useRef<SVGGElement>(null);
    const guideXRef = useRef<SVGLineElement>(null);
    const guideYRef = useRef<SVGLineElement>(null);
    const marqueeRef = useRef<SVGRectElement>(null);
    const lassoRef = useRef<SVGPathElement>(null);
    const framePreviewRef = useRef<SVGRectElement>(null);

    useImperativeHandle(
      ref,
      () => ({
        setDragOffset(dx: number, dy: number, active: boolean) {
          const svg = svgRef.current;
          const outlines = outlinesRef.current;
          if (svg) {
            if (active) svg.dataset.dragging = "true";
            else delete svg.dataset.dragging;
          }
          if (outlines) {
            outlines.style.transform = active && (dx !== 0 || dy !== 0) ? `translate3d(${dx}px, ${dy}px, 0)` : "";
          }
        },
        setGuides(guides: readonly Guide[]) {
          const gx = guideXRef.current;
          const gy = guideYRef.current;
          let hasX = false;
          let hasY = false;
          for (let i = 0; i < guides.length; i++) {
            const g = guides[i];
            if (!g) continue;
            if (g.axis === "x" && gx) {
              hasX = true;
              gx.style.display = "";
              gx.setAttribute("x1", String(g.at));
              gx.setAttribute("x2", String(g.at));
              gx.setAttribute("y1", String(g.from));
              gx.setAttribute("y2", String(g.to));
            } else if (g.axis === "y" && gy) {
              hasY = true;
              gy.style.display = "";
              gy.setAttribute("x1", String(g.from));
              gy.setAttribute("x2", String(g.to));
              gy.setAttribute("y1", String(g.at));
              gy.setAttribute("y2", String(g.at));
            }
          }
          if (gx && !hasX && gx.style.display !== "none") gx.style.display = "none";
          if (gy && !hasY && gy.style.display !== "none") gy.style.display = "none";
        },
        setMarquee(rect: Bounds | null) {
          setRect(marqueeRef.current, rect);
        },
        setFramePreview(rect: Bounds | null) {
          setRect(framePreviewRef.current, rect);
        },
        setLasso(points: readonly Point[] | null) {
          const el = lassoRef.current;
          if (!el) return;
          if (!points || points.length < 2) {
            el.removeAttribute("d");
            return;
          }
          let d = `M ${points[0]?.x ?? 0} ${points[0]?.y ?? 0}`;
          for (let i = 1; i < points.length; i++) d += ` L ${points[i]?.x ?? 0} ${points[i]?.y ?? 0}`;
          el.setAttribute("d", `${d} Z`);
        },
      }),
      [],
    );

    return (
      <svg ref={svgRef} className="layer layer--selection" aria-hidden="true" strokeWidth={1 / z}>
        <g ref={outlinesRef} className="sel-outlines">
          {selected.map((c) => (
            <rect key={c.id} className="sel-outline" x={c.frame.x} y={c.frame.y} width={c.frame.w} height={c.frame.h} rx={3} />
          ))}
        </g>
        {inkBounds.map((b, i) => (
          <rect key={i} className="sel-ink" x={b.x - 4 / z} y={b.y - 4 / z} width={b.w + 8 / z} height={b.h + 8 / z} rx={3 / z} strokeDasharray={`${4 / z} ${3 / z}`} />
        ))}
        <rect ref={marqueeRef} className="marquee" style={{ display: "none" }} />
        <rect ref={framePreviewRef} className="frame-preview" rx={3} style={{ display: "none" }} />
        <path ref={lassoRef} className="lasso" strokeDasharray={`${5 / z} ${4 / z}`} />
        <line ref={guideXRef} className="snap-guide" style={{ display: "none" }} />
        <line ref={guideYRef} className="snap-guide" style={{ display: "none" }} />
      </svg>
    );
  }),
);
