import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Camera, Viewport } from "../engine/camera";
import { unionBounds } from "../engine/camera";
import { shapeBounds } from "../engine/rigging";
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
import { notePosition, type TargetLookup } from "../engine/notes";
import type { Card, CanvasFrame, InkShape, Mark, Point } from "../types";
import { Icon } from "./icons";

const OPEN_KEY = "desk.minimap.open";
const WIDE_VIEWPORT_PX = 900;
const VIEW_RADIUS = 3.5;

function storedOpen(): boolean {
  try {
    const v = localStorage.getItem(OPEN_KEY);
    if (v !== null) return v === "1";
  } catch {
    /* private mode */
  }
  return typeof window !== "undefined" && window.innerWidth >= WIDE_VIEWPORT_PX;
}

export interface MinimapHandle {
  /** rAF-path camera sync from pan/zoom: moves the viewport rect by DOM write, no React commit. */
  syncCamera: (cam: Camera) => void;
}

interface MinimapProps {
  readonly cards: readonly Card[];
  readonly frames: readonly CanvasFrame[];
  readonly ink: readonly InkShape[];
  readonly marks: readonly Mark[];
  /** Bounds of every object a note can pin to, so anchored note dots ride their object. */
  readonly targets: TargetLookup;
  readonly selection: ReadonlySet<string>;
  /** Last committed camera; drives the layout transform between gestures. */
  readonly camera: Camera;
  readonly viewport: Viewport;
  /** `commit: false` while dragging (DOM-only camera), `true` once on pointerup. */
  readonly onCamera: (cam: Camera, commit: boolean) => void;
  /** A press outside the viewport rect: fly the board camera there (interruptible, like every other camera flight). */
  readonly onGlide: (cam: Camera) => void;
  /** A wheel over the map, already `preventDefault`ed: the board zooms instead of the page scrolling. */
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
  /** Map-px point of the press, so click jitter never cancels a jump. */
  readonly start: Point;
  /** Map-px offset of the pointer from the view's center, held for the drag; null until a jump turns into one. */
  grab: Point | null;
  last: Camera;
  /** Pressed outside the rect and flying there; a release before any drag leaves the flight to land on its own. */
  jumped: boolean;
}

function InkGlyph({ ink }: { readonly ink: MinimapInk }): ReactElement {
  if (ink.kind === "segment") return <line className="minimap__ink" x1={ink.x1} y1={ink.y1} x2={ink.x2} y2={ink.y2} />;
  if (ink.kind === "path") return <polyline className="minimap__ink" points={ink.points} />;
  if (ink.kind === "ellipse") return <ellipse className="minimap__ink" cx={ink.cx} cy={ink.cy} rx={Math.max(0.75, ink.rx)} ry={Math.max(0.75, ink.ry)} />;
  return <rect className="minimap__ink" x={ink.x} y={ink.y} width={Math.max(1.5, ink.w)} height={Math.max(1.5, ink.h)} rx={1} />;
}

/**
 * Bottom-right spatial radar: frames, cards, open sticky notes, and the live viewport rect. Its scale is anchored to the
 * padded board content, so it never jumps while you pan. Drag the viewport rect where you grabbed it; press elsewhere to glide there.
 */
export const Minimap = memo(
  forwardRef<MinimapHandle, MinimapProps>(function Minimap({ cards, frames, ink, marks, targets, selection, camera, viewport, onCamera, onGlide, onWheel }, ref): ReactElement {
    const [open, setOpen] = useState(storedOpen);
    const [dragging, setDragging] = useState(false);
    const viewRef = useRef<SVGSVGElement>(null);
    const mapRef = useRef<HTMLDivElement>(null);
    const camRef = useRef(camera);
    /** The camera on screen right now: the last imperative sync, until React commits a newer one. */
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
    const inkBounds = useMemo(() => open ? ink.map((shape) => ({ shape, bounds: shapeBounds(shape) })) : [], [open, ink]);
    const content = useMemo(
      () => open ? unionBounds([...cards.map((c) => c.frame), ...frames, ...inkBounds.map((i) => i.bounds), ...dots.map((d) => ({ x: d.x, y: d.y, w: 1, h: 1 }))]) : null,
      [open, cards, dots, frames, inkBounds],
    );
    // The camera only matters for an empty board; with content the transform is camera-independent.
    const emptyCamera = content ? null : camera;
    const t = useMemo(() => minimapTransform(minimapWorld(content, viewportWorldRect(emptyCamera ?? camRef.current, viewport))), [content, emptyCamera, viewport]);
    const tRef = useRef(t);
    tRef.current = t;
    const inkGlyphs = useMemo(() => inkBounds.map(({ shape, bounds }) => ({ id: shape.id, glyph: minimapInk(t, shape, bounds) })), [inkBounds, t]);

    // React's `onWheel` is passive, so the page would still scroll or browser-zoom under the map.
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

    // `syncCamera` can run with the previous commit's transform (first load, a board that just grew), and React
    // skips attributes it believes are unchanged. Re-writing after every commit keeps the rect true.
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

    /** The zoom is read live: a pinch forwarded mid-drag must not be undone by the next move. */
    const cameraAt = (d: MinimapDrag, p: Point): Camera => minimapPointToCamera(d.t, p, liveRef.current, viewport, d.grab ?? undefined);

    const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const rect = e.currentTarget.getBoundingClientRect();
      const start = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      // The camera on screen, not the last React commit: a wheel pan settles into state only after a pause.
      const cam = liveRef.current;
      const grab = minimapGrabOffset(tRef.current, start, cam, viewport);
      const d: MinimapDrag = { t: tRef.current, rect, start, grab, last: cam, jumped: grab === null };
      dragRef.current = d;
      setDragging(true);
      // Inside the viewport rect the press only grabs it; outside, the view flies to center the pressed point.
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
        // A click always carries a pixel or two of jitter; it must not cancel the flight it just started.
        if (!exceedsSlop(d.start, p)) return;
        d.jumped = false;
        // Take over from wherever the flight has reached, so the view never jumps under the pointer.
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

    const toggle = (): void => {
      setOpen((v) => {
        try {
          localStorage.setItem(OPEN_KEY, v ? "0" : "1");
        } catch {
          /* private mode */
        }
        return !v;
      });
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
              {inkGlyphs.map((i) => (
                <InkGlyph key={i.id} ink={i.glyph} />
              ))}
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
