import { forwardRef, memo, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { Camera, Viewport } from "../engine/camera";
import { unionBounds } from "../engine/camera";
import { boundsToMinimap, MINIMAP_SIZE, minimapPointToCamera, minimapTransform, viewportWorldRect, worldToMinimap, type MinimapTransform } from "../engine/minimap";
import { notePosition } from "../engine/notes";
import type { Card, CanvasFrame, Mark } from "../types";
import { Icon } from "./icons";

const OPEN_KEY = "desk.minimap.open";
const WIDE_VIEWPORT_PX = 900;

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
  readonly marks: readonly Mark[];
  readonly selection: ReadonlySet<string>;
  /** Last committed camera; drives the layout transform between gestures. */
  readonly camera: Camera;
  readonly viewport: Viewport;
  /** `commit: false` while dragging (DOM-only camera), `true` once on pointerup. */
  readonly onCamera: (cam: Camera, commit: boolean) => void;
}

function writeRect(el: SVGRectElement | null, t: MinimapTransform, cam: Camera, viewport: Viewport): void {
  if (!el) return;
  const r = boundsToMinimap(t, viewportWorldRect(cam, viewport));
  el.setAttribute("x", r.x.toFixed(1));
  el.setAttribute("y", r.y.toFixed(1));
  el.setAttribute("width", Math.max(2, r.w).toFixed(1));
  el.setAttribute("height", Math.max(2, r.h).toFixed(1));
}

/** Bottom-right spatial radar: frames, cards, open sticky notes, and the live viewport rect. Click or drag to pan. */
export const Minimap = memo(
  forwardRef<MinimapHandle, MinimapProps>(function Minimap({ cards, frames, marks, selection, camera, viewport, onCamera }, ref): ReactElement {
    const [open, setOpen] = useState(storedOpen);
    const viewRef = useRef<SVGRectElement>(null);
    const camRef = useRef(camera);
    camRef.current = camera;
    const dragRef = useRef<{ readonly t: MinimapTransform; readonly rect: DOMRect; last: Camera } | null>(null);

    const cardFrames = useMemo(() => new Map(cards.map((c) => [c.id, c.frame])), [cards]);
    const dots = useMemo(
      () =>
        marks.flatMap((m) => {
          const at = m.status === "resolved" ? null : notePosition(m, cardFrames);
          return at ? [{ id: m.id, ...at }] : [];
        }),
      [cardFrames, marks],
    );
    const t = useMemo(() => {
      const content = unionBounds([...cards.map((c) => c.frame), ...frames, viewportWorldRect(camera, viewport)]);
      return minimapTransform(content ?? { x: 0, y: 0, w: viewport.w, h: viewport.h });
    }, [camera, cards, frames, viewport]);
    const tRef = useRef(t);
    tRef.current = t;

    useImperativeHandle(ref, () => ({
      syncCamera: (cam) => {
        if (!dragRef.current) writeRect(viewRef.current, tRef.current, cam, viewport);
      },
    }), [viewport]);

    const panTo = (e: ReactPointerEvent<SVGSVGElement>, commit: boolean): void => {
      const d = dragRef.current;
      if (!d) return;
      const next = minimapPointToCamera(d.t, { x: e.clientX - d.rect.left, y: e.clientY - d.rect.top }, camRef.current, viewport);
      d.last = next;
      writeRect(viewRef.current, d.t, next, viewport);
      onCamera(next, commit);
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

    const view = boundsToMinimap(t, viewportWorldRect(camera, viewport));
    return (
      <div className="minimap" data-toolbar-avoid="" data-open={open || undefined} onPointerDown={(e) => e.stopPropagation()}>
        {open && (
          <svg
            className="minimap__map"
            width={MINIMAP_SIZE.w}
            height={MINIMAP_SIZE.h}
            role="img"
            aria-label="Minimap — click or drag to pan"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              dragRef.current = { t, rect: e.currentTarget.getBoundingClientRect(), last: camRef.current };
              panTo(e, false);
            }}
            onPointerMove={(e) => panTo(e, false)}
            onPointerUp={(e) => {
              panTo(e, true);
              dragRef.current = null;
            }}
            onPointerCancel={() => {
              const d = dragRef.current;
              dragRef.current = null;
              if (d) onCamera(d.last, true);
            }}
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
            <rect ref={viewRef} className="minimap__view" x={view.x} y={view.y} width={Math.max(2, view.w)} height={Math.max(2, view.h)} />
          </svg>
        )}
        <button type="button" className="minimap__toggle" aria-label="Toggle minimap" aria-expanded={open} title={open ? "Hide minimap" : "Show minimap"} onClick={toggle}>
          <Icon name="map" size={14} />
        </button>
      </div>
    );
  }),
);
