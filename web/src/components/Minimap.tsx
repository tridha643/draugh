import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Camera, Viewport } from "../engine/camera";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import {
  boundsToMinimap,
  clampViewRect,
  exceedsSlop,
  MINIMAP_SIZE,
  minimapGrabOffset,
  minimapInk,
  minimapPointToCamera,
  minimapTransform,
  minimapWorld,
  viewCenterOffset,
  viewportWorldRect,
  worldToMinimap,
  type MinimapInk,
  type MinimapTransform,
} from "../engine/minimap";
import { notePosition, type TargetLookup } from "../engine/noteTargetBounds";
import type { Card, CanvasFrame, InkShape, Mark } from "../types";
import type { Point } from "../../../src/domain/geo";
import { Icon } from "./icons";

const OPEN_KEY = "desk.minimap.open";
const WIDE_VIEWPORT_PX = 900;
const VIEW_RADIUS = 3.5;

function storedOpen(): boolean {
  try {
    const v = localStorage.getItem(OPEN_KEY);
    if (v !== null) return v === "1";
  } catch {}
  return typeof window !== "undefined" && window.innerWidth >= WIDE_VIEWPORT_PX;
}

function useMinimapOpen() {
  const [open, setOpen] = useState(storedOpen);
  const toggle = (): void => {
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? "0" : "1");
      } catch {}
      return !v;
    });
  };
  return { open, toggle };
}

export interface MinimapHandle {
  syncCamera: (cam: Camera) => void;
}

interface MinimapProps {
  readonly cards: readonly Card[];
  readonly frames: readonly CanvasFrame[];
  readonly ink: readonly InkShape[];
  readonly marks: readonly Mark[];
  readonly targets: TargetLookup;
  readonly selection: ReadonlySet<string>;
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly onCamera: (cam: Camera, commit: boolean) => void;
  readonly onGlide: (cam: Camera) => void;
  readonly onWheel?: (e: WheelEvent) => void;
}

function viewBoxTransform(r: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }): string {
  const sx = r.w / MINIMAP_SIZE.w;
  const sy = r.h / MINIMAP_SIZE.h;
  return `translate3d(${r.x.toFixed(2)}px, ${r.y.toFixed(2)}px, 0) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`;
}

function writeRect(el: SVGSVGElement | null, t: MinimapTransform, cam: Camera, viewport: Viewport): void {
  if (!el) return;
  const r = clampViewRect(boundsToMinimap(t, viewportWorldRect(cam, viewport)));
  el.style.transform = viewBoxTransform(r);
}

interface MinimapDrag {
  readonly t: MinimapTransform;
  readonly rect: DOMRect;
  readonly start: Point;
  grab: Point | null;
  last: Camera;
  jumped: boolean;
}

function MinimapInkGlyph({ ink }: { readonly ink: MinimapInk }): ReactElement {
  if (ink.kind === "segment") return <line className="minimap__ink" x1={ink.x1} y1={ink.y1} x2={ink.x2} y2={ink.y2} />;
  if (ink.kind === "path") return <polyline className="minimap__ink" points={ink.points} />;
  if (ink.kind === "ellipse") return <ellipse className="minimap__ink" cx={ink.cx} cy={ink.cy} rx={Math.max(0.75, ink.rx)} ry={Math.max(0.75, ink.ry)} />;
  return <rect className="minimap__ink" x={ink.x} y={ink.y} width={Math.max(1.5, ink.w)} height={Math.max(1.5, ink.h)} rx={1} />;
}

export const Minimap = memo(
  forwardRef<MinimapHandle, MinimapProps>(function Minimap({ cards, frames, ink, marks, targets, selection, camera, viewport, onCamera, onGlide, onWheel }, ref): ReactElement {
    const { open, toggle } = useMinimapOpen();
    const [dragging, setDragging] = useState(false);
    const viewRef = useRef<SVGSVGElement>(null);
    const mapRef = useRef<HTMLDivElement>(null);
    const camRef = useRef(camera);
    const liveRef = useRef(camera);
    if (camRef.current !== camera) liveRef.current = camera;
    camRef.current = camera;
    const dragRef = useRef<MinimapDrag | null>(null);

    const dots = useMemo(
      () =>
        open ? marks.flatMap((m) => {
          const at = m.status === "resolved" ? null : notePosition(m, targets);
          return at ? [{ id: m.id, ...at }] : [];
        }) : [],
      [open, targets, marks],
    );
    const inkBounds = useMemo(() => open ? ink.map((shape) => ({ shape, bounds: inkShapeBounds(shape) })) : [], [open, ink]);
    const content = useMemo(
      () => open ? unionBoundsOrNull([...cards.map((c) => c.frame), ...frames, ...inkBounds.map((i) => i.bounds), ...dots.map((d) => ({ x: d.x, y: d.y, w: 1, h: 1 }))]) : null,
      [open, cards, dots, frames, inkBounds],
    );
    const emptyCamera = content ? null : camera;
    const t = useMemo(() => minimapTransform(minimapWorld(content, viewportWorldRect(emptyCamera ?? camRef.current, viewport))), [content, emptyCamera, viewport]);
    const tRef = useRef(t);
    tRef.current = t;
    const inkGlyphs = useMemo(() => inkBounds.map(({ shape, bounds }) => (
      <MinimapInkGlyph key={shape.id} ink={minimapInk(t, shape, bounds)} />
    )), [inkBounds, t]);

    useEffect(() => {
      const map = mapRef.current;
      if (!map || !onWheel) return;
      const forward = (e: WheelEvent): void => {
        e.preventDefault();
        onWheel(e);
      };
      map.addEventListener("wheel", forward, { passive: false });
      return () => map.removeEventListener("wheel", forward);
    }, [onWheel, open]);

    useImperativeHandle(ref, () => ({
      syncCamera: (cam) => {
        liveRef.current = cam;
        if (!dragRef.current || dragRef.current.jumped) writeRect(viewRef.current, tRef.current, cam, viewport);
      },
    }), [viewport]);

    // why: React skips attributes it believes are unchanged, so every commit rewrites the rect that `syncCamera` moved behind its back.
    useLayoutEffect(() => {
      if (!dragRef.current) writeRect(viewRef.current, t, liveRef.current, viewport);
    });

    const moveCamera = (d: MinimapDrag, next: Camera, commit: boolean): void => {
      d.last = next;
      writeRect(viewRef.current, d.t, next, viewport);
      onCamera(next, commit);
    };

    const endDrag = (): void => {
      dragRef.current = null;
      setDragging(false);
    };

    const pointOf = (d: MinimapDrag, e: ReactPointerEvent<HTMLDivElement>): Point => ({ x: e.clientX - d.rect.left, y: e.clientY - d.rect.top });

    const cameraAt = (d: MinimapDrag, p: Point): Camera => minimapPointToCamera(d.t, p, liveRef.current, viewport, d.grab ?? undefined);

    const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const rect = e.currentTarget.getBoundingClientRect();
      const start = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const cam = liveRef.current;
      const grab = minimapGrabOffset(tRef.current, start, cam, viewport);
      const d: MinimapDrag = { t: tRef.current, rect, start, grab, last: cam, jumped: grab === null };
      dragRef.current = d;
      setDragging(true);
      if (d.jumped) {
        d.last = cameraAt(d, start);
        onGlide(d.last);
      }
    };

    const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
      const d = dragRef.current;
      if (!d) return;
      const p = pointOf(d, e);
      if (d.jumped) {
        if (!exceedsSlop(d.start, p)) return;
        d.jumped = false;
        d.grab = viewCenterOffset(d.t, p, liveRef.current, viewport);
      }
      moveCamera(d, cameraAt(d, p), false);
    };

    const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.jumped) moveCamera(d, cameraAt(d, pointOf(d, e)), true);
      endDrag();
    };

    const view = clampViewRect(boundsToMinimap(t, viewportWorldRect(camera, viewport)));
    return (
      <div className="minimap" data-toolbar-avoid="" data-open={open || undefined} data-dragging={dragging || undefined} onPointerDown={(e) => e.stopPropagation()}>
        {open && (
          <div
            ref={mapRef}
            className="minimap__map"
            style={{ width: MINIMAP_SIZE.w, height: MINIMAP_SIZE.h }}
            role="img"
            aria-label="Minimap — drag the view or click to pan"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              const d = dragRef.current;
              if (!d) return;
              if (!d.jumped) onCamera(d.last, true);
              endDrag();
            }}
          >
            <svg
              className="minimap__content"
              width={MINIMAP_SIZE.w}
              height={MINIMAP_SIZE.h}
              viewBox={`0 0 ${MINIMAP_SIZE.w} ${MINIMAP_SIZE.h}`}
              aria-hidden="true"
            >
              {frames.map((f) => {
                const r = boundsToMinimap(t, f);
                return <rect key={f.id} className="minimap__frame" x={r.x} y={r.y} width={r.w} height={r.h} />;
              })}
              {inkGlyphs}
              {cards.map((c) => {
                const r = boundsToMinimap(t, c.frame);
                return (
                  <rect
                    key={c.id}
                    className="minimap__card"
                    data-selected={selection.has(c.id) || undefined}
                    x={r.x}
                    y={r.y}
                    width={Math.max(1.5, r.w)}
                    height={Math.max(1.5, r.h)}
                    rx={2}
                  />
                );
              })}
              {dots.map((d) => {
                const at = worldToMinimap(t, d);
                return <circle key={d.id} className="minimap__mark" cx={at.x} cy={at.y} r={2} />;
              })}
            </svg>
            <svg
              ref={viewRef}
              className="minimap__view"
              data-minimap-view=""
              width={MINIMAP_SIZE.w}
              height={MINIMAP_SIZE.h}
              viewBox={`0 0 ${MINIMAP_SIZE.w} ${MINIMAP_SIZE.h}`}
              style={{ transform: viewBoxTransform(view) }}
              aria-hidden="true"
            >
              <rect x={0} y={0} width={MINIMAP_SIZE.w} height={MINIMAP_SIZE.h} rx={VIEW_RADIUS} />
            </svg>
          </div>
        )}
        <button type="button" className="minimap__toggle" aria-label="Toggle minimap" aria-expanded={open} title={open ? "Hide minimap" : "Show minimap"} onClick={toggle}>
          <Icon name="map" size={14} />
        </button>
      </div>
    );
  }),
);
