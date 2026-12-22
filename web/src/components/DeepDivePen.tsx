/** Deep Dive's red pen: the live stroke, the strokes drawn this visit, and the surface that takes the pointer. */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { strokePath } from "../primitives/InkLayer";
import type { InkPoint } from "../types";

export const PEN_SIZE = 5;

/** The live stroke under the pen: drawn straight into one `<path>`, handed to `onStroke` on release. */
export function useRedPen(active: boolean, onStroke: (points: InkPoint[]) => void) {
  const draftPathRef = useRef<SVGPathElement>(null);
  const draftPointsRef = useRef<InkPoint[] | null>(null);
  const rafRef = useRef<number | null>(null);

  const flushDraft = () => {
    rafRef.current = null;
    const el = draftPathRef.current;
    const pts = draftPointsRef.current;
    if (!el) return;
    if (!pts || pts.length === 0) {
      el.removeAttribute("d");
      return;
    }
    const d = strokePath(pts, PEN_SIZE);
    if (d) el.setAttribute("d", d);
  };

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const local = (e: ReactPointerEvent<SVGSVGElement>): InkPoint => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top, e.pressure || 0.5];
  };

  const end = (): InkPoint[] | null => {
    const pts = draftPointsRef.current;
    draftPointsRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    draftPathRef.current?.removeAttribute("d");
    return pts;
  };

  const handlers = active
    ? {
        onPointerDown: (e: ReactPointerEvent<SVGSVGElement>) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draftPointsRef.current = [local(e)];
          flushDraft();
        },
        onPointerMove: (e: ReactPointerEvent<SVGSVGElement>) => {
          const pts = draftPointsRef.current;
          if (!pts) return;
          pts.push(local(e));
          if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushDraft);
        },
        onPointerUp: () => {
          const pts = end();
          if (pts && pts.length > 1) onStroke(pts);
        },
        onPointerCancel: () => void end(),
      }
    : {};
  return { draftPathRef, handlers };
}

/** Strokes drawn on this card during this visit and still on the board: what Undo takes back and the mark carries. */
export function useVisitStrokes(cardId: string, onMark: (cardId: string, shapeIds: readonly string[]) => void, onUndoStroke: (shapeId: string) => void) {
  const sessionRef = useRef<string[]>([]);
  const [undoable, setUndoable] = useState(0);
  const onMarkRef = useRef(onMark);
  onMarkRef.current = onMark;
  // Leaving the card by any road (another card, Close, Escape, the card being deleted) sends this visit's strokes once.
  useEffect(() => {
    const drawn: string[] = [];
    sessionRef.current = drawn;
    setUndoable(0);
    return () => {
      if (drawn.length > 0) onMarkRef.current(cardId, drawn);
    };
  }, [cardId]);

  const add = (id: string): void => {
    sessionRef.current.push(id);
    setUndoable(sessionRef.current.length);
  };
  const undo = (): boolean => {
    const id = sessionRef.current.pop();
    if (id === undefined) return false;
    setUndoable(sessionRef.current.length);
    onUndoStroke(id);
    return true;
  };
  return { undoable, add, undo };
}

type RedPen = ReturnType<typeof useRedPen>;

/** The red pen for a viewer who may draw: whether it is on, the live stroke, and Undo for this visit. */
export interface PenState extends RedPen {
  readonly on: boolean;
  readonly undoable: number;
  readonly onToggle: () => void;
  readonly onUndo: () => void;
}

export function PenSurface({ pen }: { readonly pen: PenState | null }): ReactElement | null {
  if (!pen) return null;
  return (
    <svg className="dive-ink" data-pen={pen.on || undefined} aria-hidden={!pen.on} {...pen.handlers}>
      <path ref={pen.draftPathRef} />
    </svg>
  );
}
