import { forwardRef, memo, useImperativeHandle, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from "react";
import type { LiveZoom } from "../engine/liveZoom";
import {
  cursorForRigHandle,
  worldWaypoints,
} from "../engine/rigging";
import { CORNER_HANDLES, EDGE_HANDLES, isLineShape, isWaypoint, lineEndpoints, lineMidpoint, normalizeDegrees, rigFrame, rigHandlePoint, selectionBounds, type BoxHandle, type RigHandle, type RigItem, type RigShape } from "../engine/riggingGeometry";

const HANDLE_PX = 8;
const GRABBER_PX = 9;
const HIT_PX = 18;
const STEM_PX = 22;
const EDGE_MIN_PX = 48;
const READOUT_GAP_PX = 12;
const READOUT_H_PX = 20;
const MONO_CHAR_PX = 6.6;

export type RigReadout = { readonly kind: "size"; readonly w: number; readonly h: number } | { readonly kind: "angle"; readonly rad: number };

export interface RiggingBoxProps {
  /** Selected cards (any object with `id` + `frame`). */
  readonly cards: readonly RigItem[];
  /** Selected ink shapes. */
  readonly shapes: readonly RigShape[];
  /** Painted camera zoom; every stroke and handle is divided by it, live through a pinch or wheel zoom, to stay screen-crisp. */
  readonly zoom: LiveZoom;
  /** Live dimension/angle pill, shown only while a transform gesture is active. */
  readonly activeReadout?: RigReadout | null;
  /** Fires on pointerdown on any handle. Propagation is left to the caller. */
  readonly onHandlePointerDown?: (handle: RigHandle, e: ReactPointerEvent<SVGGElement>) => void;
}

export interface LiveRigState {
  readonly cards: readonly RigItem[];
  readonly shapes: readonly RigShape[];
  readonly readout: RigReadout | null;
}

export interface RiggingBoxHandle {
  /** Carries the box with a card/group drag on rAF (DOM-only); `active: false` snaps it back for the commit render. */
  setDragOffset(dx: number, dy: number, active: boolean): void;
  /** Mid-rig live geometry + readout isolated inside RiggingBox so App and the board perform 0 renders per frame. */
  setLive(next: LiveRigState | null): void;
}

export const formatReadout = (r: RigReadout): string => (r.kind === "size" ? `${Math.round(r.w)} × ${Math.round(r.h)}` : `${normalizeDegrees(r.rad)}°`);

const CSS = `
.rig-layer { position: absolute; left: 0; top: 0; width: 1px; height: 1px; overflow: visible; z-index: 5; fill: none; pointer-events: none; }
.rig-box { stroke: var(--accent, var(--blue)); }
.rig-stem { stroke: var(--accent, var(--blue)); }
.rig-handle__hit { fill: transparent; stroke: none; pointer-events: all; }
.rig-handle__mark { fill: var(--ground); stroke: var(--accent, var(--blue)); pointer-events: none; transition: fill 120ms ease; }
.rig-handle:hover .rig-handle__mark, .rig-handle:active .rig-handle__mark { fill: var(--accent, var(--blue)); }
.rig-handle[data-rig-handle="mid"] .rig-handle__mark { fill: color-mix(in srgb, var(--accent, var(--blue)) 22%, var(--ground)); }
.rig-handle[data-rig-handle="mid"]:hover .rig-handle__mark { fill: var(--accent, var(--blue)); }
.rig-layer[data-dragging] { will-change: transform; }
.rig-layer[data-dragging] .rig-readout { display: none; }
.rig-readout { pointer-events: none; opacity: 1; transition: opacity 120ms var(--ease-out); }
@starting-style { .rig-readout { opacity: 0; } }
.rig-readout__bg { fill: var(--surface); stroke: var(--rule); }
.rig-readout__text { fill: var(--ink); font: 400 11px/1 var(--mono); letter-spacing: 0.02em; font-variant-numeric: tabular-nums; }
`;

interface HandleProps {
  readonly handle: RigHandle;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly round: boolean;
  readonly rotation: number;
  readonly onPointerDown?: RiggingBoxProps["onHandlePointerDown"];
}

function Handle({ handle, x, y, z, round, rotation, onPointerDown }: HandleProps): ReactElement {
  const s = (round ? GRABBER_PX : HANDLE_PX) / z;
  const hit = HIT_PX / z;
  return (
    <g
      className="rig-handle"
      data-rig-handle={handle}
      style={{ cursor: cursorForRigHandle(handle, rotation) }}
      onPointerDown={onPointerDown ? (e) => onPointerDown(handle, e) : undefined}
    >
      {isWaypoint(handle) && <title>Alt-drag to add a point · Double-click to remove</title>}
      {handle === "mid" && <title>Drag to bend · Alt-drag to add a point · Double-click to straighten</title>}
      <rect className="rig-handle__hit" x={x - hit / 2} y={y - hit / 2} width={hit} height={hit} />
      {round ? (
        <circle className="rig-handle__mark" cx={x} cy={y} r={s / 2} />
      ) : (
        <rect className="rig-handle__mark" x={x - s / 2} y={y - s / 2} width={s} height={s} rx={1.5 / z} />
      )}
    </g>
  );
}

function Readout({ text, x, y, z }: { readonly text: string; readonly x: number; readonly y: number; readonly z: number }): ReactElement {
  const w = text.length * MONO_CHAR_PX + 14;
  return (
    <g className="rig-readout" data-rig-readout="" transform={`translate(${x} ${y}) scale(${1 / z})`}>
      <rect className="rig-readout__bg" x={-w / 2} y={0} width={w} height={READOUT_H_PX} rx={3} strokeWidth={1} />
      <text className="rig-readout__text" x={0} y={READOUT_H_PX / 2} textAnchor="middle" dominantBaseline="central">
        {text}
      </text>
    </g>
  );
}

/**
 * World-space rigging overlay — the one selection box: hairline box, 8 resize handles, rotation grabber, line
 * endpoints + curve midpoint, and a live readout pill. Moves imperatively with drags via `setDragOffset`.
 */
export const RiggingBox = memo(
  forwardRef<RiggingBoxHandle, RiggingBoxProps>(function RiggingBox({ cards, shapes, zoom, activeReadout = null, onHandlePointerDown }, ref): ReactElement | null {
  const z = useSyncExternalStore(zoom.subscribe, zoom.get);
  const svgRef = useRef<SVGSVGElement>(null);
  const [live, setLive] = useState<LiveRigState | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      setDragOffset(dx: number, dy: number, active: boolean) {
        const svg = svgRef.current;
        if (!svg) return;
        svg.style.transform = active && (dx !== 0 || dy !== 0) ? `translate(${dx}px, ${dy}px)` : "";
        if (active) svg.dataset.dragging = "";
        else delete svg.dataset.dragging;
      },
      setLive(next: LiveRigState | null) {
        setLive(next);
      },
    }),
    [],
  );
  const shownCards = live ? live.cards : cards;
  const shownShapes = live ? live.shapes : shapes;
  const shownReadout = live ? live.readout : activeReadout;
  const frame = rigFrame(shownCards, shownShapes);
  const outer = selectionBounds(shownCards, shownShapes);
  if (!frame || !outer) return null;

  const lone = shownCards.length === 0 && shownShapes.length === 1 ? shownShapes[0] : undefined;
  const readoutText = shownReadout ? formatReadout(shownReadout) : null;
  const style = (
    <style href="desk-rigging-box" precedence="default">
      {CSS}
    </style>
  );
  const wrap = (kind: "line" | "box", children: ReactNode): ReactElement => (
    <>
      {style}
      <svg ref={svgRef} className="rig-layer" data-rig-box={kind} aria-hidden="true" strokeWidth={1 / z}>
        {children}
      </svg>
    </>
  );

  if (lone && isLineShape(lone)) {
    const { start, end } = lineEndpoints(lone);
    const knots = worldWaypoints(lone);
    const mid = knots.length ? null : lineMidpoint(lone);
    return wrap(
      "line",
      <>
        <Handle handle="start" x={start.x} y={start.y} z={z} round rotation={0} onPointerDown={onHandlePointerDown} />
        <Handle handle="end" x={end.x} y={end.y} z={z} round rotation={0} onPointerDown={onHandlePointerDown} />
        {mid && <Handle handle="mid" x={mid.x} y={mid.y} z={z} round rotation={0} onPointerDown={onHandlePointerDown} />}
        {knots.map((p, i) => (
          <Handle key={i} handle={`waypoint-${i}`} x={p.x} y={p.y} z={z} round rotation={0} onPointerDown={onHandlePointerDown} />
        ))}
        {readoutText && <Readout text={readoutText} x={(start.x + end.x) / 2} y={outer.y + outer.h + READOUT_GAP_PX / z} z={z} />}
      </>,
    );
  }

  const { bounds: b, rotation } = frame;
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const showNS = b.w * z >= EDGE_MIN_PX;
  const showEW = b.h * z >= EDGE_MIN_PX;
  const edges = EDGE_HANDLES.filter((h) => (h === "n" || h === "s" ? showNS : showEW));
  const rotatable = shownShapes.length > 0;
  const stemTop = b.y - STEM_PX / z;
  const deg = (rotation * 180) / Math.PI;
  // Handle positions are computed in the unrotated frame; the group transform turns them with the box.
  const flat = { bounds: b, rotation: 0 };
  const handle = (h: BoxHandle): ReactElement => {
    const p = rigHandlePoint(flat, h);
    return <Handle key={h} handle={h} x={p.x} y={p.y} z={z} round={false} rotation={rotation} onPointerDown={onHandlePointerDown} />;
  };
  const rotating = shownReadout?.kind === "angle";

  return wrap(
    "box",
    <>
      <g transform={rotation === 0 ? undefined : `rotate(${deg} ${cx} ${cy})`}>
        <rect className="rig-box" x={b.x} y={b.y} width={b.w} height={b.h} rx={3 / z} />
        {rotatable && <line className="rig-stem" x1={cx} y1={b.y} x2={cx} y2={stemTop} />}
        {edges.map(handle)}
        {CORNER_HANDLES.map(handle)}
        {rotatable && <Handle handle="rotate" x={cx} y={stemTop} z={z} round rotation={rotation} onPointerDown={onHandlePointerDown} />}
      </g>
      {readoutText &&
        (rotating ? (
          <Readout text={readoutText} x={outer.x + outer.w / 2} y={outer.y - (STEM_PX + GRABBER_PX + READOUT_GAP_PX + READOUT_H_PX) / z} z={z} />
        ) : (
          <Readout text={readoutText} x={outer.x + outer.w / 2} y={outer.y + outer.h + READOUT_GAP_PX / z} z={z} />
        ))}
    </>,
  );
}),
);
