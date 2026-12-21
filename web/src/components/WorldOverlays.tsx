import { forwardRef, memo, useImperativeHandle, useMemo, useRef, useSyncExternalStore, type ReactElement } from "react";
import { geoPaths } from "../engine/geo";
import { edgeHead, edgeShaft } from "../engine/bindings";
import type { Guide } from "../engine/interaction";
import type { LiveZoom } from "../engine/liveZoom";
import { snapPorts, type SnapHit } from "../engine/snap";
import type { Bounds, Card, Edge, Frame, Point } from "../types";

/** Bend handle radius in screen px. */
const MID_HANDLE_PX = 5;

/** One card-bound edge: zoom-invariant shaft paired with a zoom-scaled head + dash pattern. */
const EdgeView = memo(function EdgeView({
  edge,
  from,
  to,
  z,
  selected,
  emphasized,
  dimmed,
}: {
  edge: Edge;
  from: Frame;
  to: Frame;
  z: number;
  selected: boolean;
  emphasized: boolean;
  dimmed: boolean;
}): ReactElement {
  const { id, routing, style, bend } = edge;
  const fromX = from.x;
  const fromY = from.y;
  const fromW = from.w;
  const fromH = from.h;
  const toX = to.x;
  const toY = to.y;
  const toW = to.w;
  const toH = to.h;
  const bendX = bend?.x;
  const bendY = bend?.y;
  const shaft = useMemo(
    () =>
      edgeShaft(
        { x: fromX, y: fromY, w: fromW, h: fromH },
        { x: toX, y: toY, w: toW, h: toH },
        {
          id,
          routing,
          style,
          bend: bendX !== undefined && bendY !== undefined ? { x: bendX, y: bendY } : undefined,
        },
      ),
    [fromX, fromY, fromW, fromH, toX, toY, toW, toH, id, routing, style, bendX, bendY],
  );
  const headSize = 7 / z;
  const head = useMemo(() => edgeHead(shaft, headSize), [shaft, headSize]);
  const strokeW = 1.5 / z;
  return (
    <g
      data-edge-id={edge.id}
      data-selected={selected || undefined}
      data-active={emphasized ? "branch" : undefined}
      data-dim={dimmed ? "branch" : undefined}
      data-edge-style={edge.style ?? "smooth"}
      data-routing={edge.routing ?? "curved"}
      strokeWidth={selected ? strokeW * 1.6 : emphasized ? strokeW * 1.25 : strokeW}
      style={edge.color ? { stroke: edge.color } : undefined}
    >
      <path data-edge-shaft="" d={shaft.shaft} strokeDasharray={head.dash} strokeDashoffset={head.dashOffset} />
      <path data-edge-arrow="" d={head.head} />
      {selected && <circle data-edge-mid={edge.id} className="edge-mid" cx={shaft.mid.x} cy={shaft.mid.y} r={MID_HANDLE_PX / z} strokeWidth={1.25 / z} />}
    </g>
  );
});

/** System lineage connectors, drawn under the cards. Stroke widths are divided by zoom to stay hairline. */
export const LineageLayer = memo(function LineageLayer({
  cards,
  edges,
  z,
  selectedId = null,
  focusCardId = null,
}: {
  cards: readonly Card[];
  edges: readonly Edge[];
  z: number;
  selectedId?: string | null;
  focusCardId?: string | null;
}): ReactElement {
  const frames = useMemo(() => new Map(cards.map((c) => [c.id, c.frame])), [cards]);
  return (
    <svg className="layer layer--lineage" aria-hidden="true">
      {edges.map((e) => {
        const a = frames.get(e.from);
        const b = frames.get(e.to);
        if (!a || !b) return null;
        const touchesFocus = focusCardId !== null && (e.from === focusCardId || e.to === focusCardId);
        const dimmed = focusCardId !== null && !touchesFocus && e.id !== selectedId;
        return <EdgeView key={e.id} edge={e} from={a} to={b} z={z} selected={e.id === selectedId} emphasized={touchesFocus} dimmed={dimmed} />;
      })}
    </svg>
  );
});

const PORT_PX = 7;
const ACTIVE_PORT_PX = 11;

const SnapOverlayContent = memo(function SnapOverlayContent({ hits, zoom }: { hits: readonly SnapHit[]; zoom: LiveZoom }): ReactElement {
  const z = useSyncExternalStore(zoom.subscribe, zoom.get);
  return (
    <svg className="layer layer--snap" data-snap-overlay="" aria-hidden="true" strokeWidth={1.25 / z}>
      {hits.map((hit) => {
        const t = hit.target;
        const c = { x: t.bounds.x + t.bounds.w / 2, y: t.bounds.y + t.bounds.h / 2 };
        const rotate = t.rotation ? `rotate(${(t.rotation * 180) / Math.PI} ${c.x} ${c.y})` : undefined;
        return (
          <g key={`${t.kind}:${t.id}`} data-snap-target={`${t.kind}:${t.id}`}>
            <path className="snap-outline" d={geoPaths(t.outline, t.bounds).outline} transform={rotate} strokeDasharray={`${4 / z} ${3 / z}`} />
            {snapPorts(t).map((port) => {
              const active = port.anchor === hit.anchor;
              return (
                <circle
                  key={port.anchor}
                  className="snap-port"
                  data-snap-port={port.anchor}
                  data-active={active || undefined}
                  cx={port.point.x}
                  cy={port.point.y}
                  r={(active ? ACTIVE_PORT_PX : PORT_PX) / z / 2}
                />
              );
            })}
          </g>
        );
      })}
    </svg>
  );
});

/**
 * Magnetic snap feedback while drawing or re-attaching a line or arrow: a calm outline around each candidate target
 * and its eight perimeter ports (screen-crisp at `1 / z`), with the port the endpoint is glued to drawn as a filled ring.
 */
export const SnapOverlay = memo(function SnapOverlay({ hits, zoom }: { hits: readonly SnapHit[]; zoom: LiveZoom }): ReactElement | null {
  if (hits.length === 0) return null;
  return <SnapOverlayContent hits={hits} zoom={zoom} />;
});

export interface SelectionOverlayHandle {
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
  /** Painted camera zoom: marquee, lasso and snap-guide hairlines stay 1 screen px through a live zoom. */
  readonly zoom: LiveZoom;
}

/** Marquee, lasso, frame preview and snap guides, driven imperatively; the RiggingBox is the only selection box. */
export const SelectionOverlay = memo(
  forwardRef<SelectionOverlayHandle, SelectionOverlayProps>(function SelectionOverlay({ zoom }, ref): ReactElement {
    const z = useSyncExternalStore(zoom.subscribe, zoom.get);
    const guideXRef = useRef<SVGLineElement>(null);
    const guideYRef = useRef<SVGLineElement>(null);
    const marqueeRef = useRef<SVGRectElement>(null);
    const lassoRef = useRef<SVGPathElement>(null);
    const framePreviewRef = useRef<SVGRectElement>(null);

    useImperativeHandle(
      ref,
      () => ({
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
      <svg className="layer layer--selection" aria-hidden="true" strokeWidth={1 / z}>
        <rect ref={marqueeRef} className="marquee" style={{ display: "none" }} />
        <rect ref={framePreviewRef} className="frame-preview" rx={3} style={{ display: "none" }} />
        <path ref={lassoRef} className="lasso" strokeDasharray={`${5 / z} ${4 / z}`} />
        <line ref={guideXRef} className="snap-guide" style={{ display: "none" }} />
        <line ref={guideYRef} className="snap-guide" style={{ display: "none" }} />
      </svg>
    );
  }),
);
