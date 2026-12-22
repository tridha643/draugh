import { isItemLocked, parentState } from "../engine/structure";
import { memo, useEffect, useRef, type CSSProperties, type ReactElement } from "react";
import type { CanvasFrame } from "../types";

interface FrameLayerProps {
  readonly frames: readonly CanvasFrame[];
  readonly selected: string | null;
  readonly editing: string | null;
  readonly z: number;
  readonly onRename: (id: string, name: string) => void;
  readonly onDelete?: (id: string) => void;
  /** Agent `canvas_draw` frames: cobalt, read-only, never a drag or rename handle. */
  readonly agent?: boolean;
}

function FrameTitleInput({ frame, onDone }: { readonly frame: CanvasFrame; readonly onDone: (name: string) => void }): ReactElement {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      className="canvas-frame__input"
      defaultValue={frame.name}
      aria-label="Frame name"
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
    />
  );
}

/** Grouping frames under cards and ink: hairline 3px outline + floating mono title (the drag/rename handle). */
export const FrameLayer = memo(function FrameLayer({ frames, selected, editing, z, onRename, onDelete, agent = false }: FrameLayerProps): ReactElement {
  return (
    <div className="frames-layer" data-agent={agent || undefined} style={{ "--z": z } as CSSProperties}>
      {frames.map((f) => {
        const clip = parentState(frames, f).clip;
        const clipPath = clip ? `inset(${clip.y - f.y}px ${f.x + f.w - clip.x - clip.w}px ${f.y + f.h - clip.y - clip.h}px ${clip.x - f.x}px)` : undefined;
        return (
          <div
            key={f.id}
            className="canvas-frame"
            data-frame-id={f.id}
            data-selected={selected === f.id || undefined}
            style={{ clipPath, transform: `translate3d(${f.x}px, ${f.y}px, 0)`, width: f.w, height: f.h }}
          >
            <div className="canvas-frame__title">
              {editing === f.id ? (
                <FrameTitleInput frame={f} onDone={(name) => onRename(f.id, name)} />
              ) : (
                <>
                  <span className="canvas-frame__label" data-frame-label={agent ? undefined : f.id}>
                    {f.name}
                  </span>
                  {!agent && onDelete && !isItemLocked(frames, f) && (
                    <button
                      type="button"
                      className="canvas-frame__delete"
                      data-frame-delete={f.id}
                      aria-label={`Delete ${f.name}`}
                      title="Delete frame"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onDelete(f.id)}
                    >
                      ×
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
});
