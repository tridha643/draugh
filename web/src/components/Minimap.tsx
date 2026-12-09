import { forwardRef, memo, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Camera, Viewport } from "../engine/camera";
import { unionBounds } from "../engine/camera";
import { shapeBounds } from "../engine/rigging";
import {
  boundsToMinimap,
  clampViewRect,
  MINIMAP_SIZE,
  minimapGrabOffset,
  minimapPointToCamera,
  minimapTransform,
  minimapWorld,
  viewportWorldRect,
  worldToMinimap,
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
  /** Minimap-px offset of the press from the viewport rect's center; zero when the press landed outside it. */
  readonly grab: Point;
  last: Camera;
  /** Pressed outside the rect and flying there; a release before any drag leaves the flight to land on its own. */
  jumped: boolean;
  /** Client px of the press, so click jitter never cancels a jump. */
  readonly press: Point;
}

/** Pointer travel (px) after a jump press that turns it into a drag. */
const JUMP_SLOP_PX = 3;

/**
 * Bottom-right spatial radar: frames, cards, open sticky notes, and the live viewport rect. Its scale is anchored to the
 * padded board content, so it never jumps while you pan. Drag the viewport rect where you grabbed it; press elsewhere to glide there.
 */
export const Minimap = memo(
  forwardRef<MinimapHandle, MinimapProps>(function Minimap({ cards, frames, ink, marks, targets, selection, camera, viewport, onCamera, onGlide }, ref): ReactElement {
    const [open, setOpen] = useState(storedOpen);
    const [dragging, setDragging] = useState(false);
    const viewRef = useRef<SVGSVGElement>(null);
    const camRef = useRef(camera);
    /** The camera on screen right now: the last imperative sync, until React commits a newer one. */
    const liveRef = useRef(camera);
    if (camRef.current !== camera) liveRef.current = camera;
    camRef.current = camera;
    const dragRef = useRef<MinimapDrag | null>(null);

    const dots = useMemo(
      () =>
        marks.flatMap((m) => {
          const at = m.status === "resolved" ? null : notePosition(m, targets);
          return at ? [{ id: m.id, ...at }] : [];
        }),
      [targets, marks],
    );
    const content = useMemo(
      () => unionBounds([...cards.map((c) => c.frame), ...frames, ...ink.map(shapeBounds), ...dots.map((d) => ({ x: d.x, y: d.y, w: 1, h: 1 }))]),
      [cards, dots, frames, ink],
    );
    // The camera only matters for an empty board; with content the transform is camera-independent.
    const emptyCamera = content ? null : camera;
    const t = useMemo(() => minimapTransform(minimapWorld(content, viewportWorldRect(emptyCamera ?? camRef.current, viewport))), [content, emptyCamera, viewport]);
    const tRef = useRef(t);
    tRef.current = t;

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

    const cameraAt = (d: MinimapDrag, e: ReactPointerEvent<HTMLDivElement>): Camera =>
      minimapPointToCamera(d.t, { x: e.clientX - d.rect.left, y: e.clientY - d.rect.top }, camRef.current, viewport, d.grab);

    const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const rect = e.currentTarget.getBoundingClientRect();
      const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const grab = minimapGrabOffset(t, p, camRef.current, viewport);
      // Inside the viewport rect the press only grabs it; outside, the view flies to center the pressed point.
      const jumped = grab.x === 0 && grab.y === 0;
      const d: MinimapDrag = { t, rect, grab, last: camRef.current, jumped, press: { x: e.clientX, y: e.clientY } };
      dragRef.current = d;
      setDragging(true);
      if (jumped) {
        d.last = cameraAt(d, e);
        onGlide(d.last);
      }
    };

    const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
      const d = dragRef.current;
      if (!d) return;
      if (d.jumped && Math.hypot(e.clientX - d.press.x, e.clientY - d.press.y) < JUMP_SLOP_PX) return;
      d.jumped = false;
      moveCamera(d, cameraAt(d, e), false);
    };

    const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.jumped) moveCamera(d, cameraAt(d, e), true);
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
