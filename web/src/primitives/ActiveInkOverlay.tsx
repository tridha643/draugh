import { forwardRef, memo, useImperativeHandle, useRef, type ReactElement } from "react";
import { inkPathOrigin, localizeInkShape } from "../engine/inkPathCache";
import type { InkShape } from "../types";
import { translateTransform } from "./InkShapeView";
import { setTransformAttr, paintRoughPath, hidePooledPaths, type PreviewSlot, paintFreehand, renderPreviewSlot } from "./inkPreviewSlot";
import { type RoughShape, computeRoughPaths, SVG_NS, INK_COLOR, roughStrokeWidth } from "./roughInkPaths";

export interface ActiveInkOverlayHandle {
  setDraft(shape: InkShape | null): void;
  setPreviewShapes(shapes: readonly InkShape[] | null): void;
}

function clearDraftStroke(strokeEl: SVGPathElement): void {
  if (strokeEl.getAttribute("d")) strokeEl.removeAttribute("d");
  strokeEl.removeAttribute("transform");
}

function paintRoughDraft(roughEl: SVGGElement, pool: SVGPathElement[], shape: RoughShape): void {
  setTransformAttr(roughEl, translateTransform(inkPathOrigin(shape)));
  const paths = computeRoughPaths(localizeInkShape(shape));
  for (let i = 0; i < paths.length; i++) {
    const spec = paths[i];
    if (!spec) continue;
    let el = pool[i];
    if (!el) {
      el = document.createElementNS(SVG_NS, "path");
      el.setAttribute("fill", "none");
      el.setAttribute("stroke", INK_COLOR);
      roughEl.appendChild(el);
      pool.push(el);
    }
    paintRoughPath(el, spec, roughStrokeWidth(shape));
  }
  hidePooledPaths(pool, paths.length);
}

export const ActiveInkOverlay = memo(
  forwardRef<ActiveInkOverlayHandle>(function ActiveInkOverlay(_props, ref): ReactElement {
    const strokeRef = useRef<SVGPathElement>(null);
    const roughRef = useRef<SVGGElement>(null);
    const previewRef = useRef<SVGGElement>(null);
    const pathPoolRef = useRef<SVGPathElement[]>([]);
    const previewPoolRef = useRef<PreviewSlot[]>([]);

    useImperativeHandle(
      ref,
      () => ({
        setDraft(shape: InkShape | null) {
          const strokeEl = strokeRef.current;
          const roughEl = roughRef.current;
          if (!strokeEl || !roughEl) return;
          const pool = pathPoolRef.current;

          if (!shape || shape.kind === "text") {
            clearDraftStroke(strokeEl);
            roughEl.removeAttribute("transform");
            hidePooledPaths(pool, 0);
            return;
          }

          if (shape.kind === "stroke") {
            strokeEl.style.color = shape.color ?? "";
            setTransformAttr(strokeEl, translateTransform(inkPathOrigin(shape)));
            paintFreehand(strokeEl, localizeInkShape(shape));
            roughEl.removeAttribute("transform");
            hidePooledPaths(pool, 0);
            return;
          }

          clearDraftStroke(strokeEl);
          paintRoughDraft(roughEl, pool, shape);
        },
        setPreviewShapes(shapes: readonly InkShape[] | null) {
          const root = previewRef.current;
          if (!root) return;
          const pool = previewPoolRef.current;
          const count = shapes?.length ?? 0;
          for (let i = 0; i < count; i++) {
            let slot = pool[i];
            if (!slot) {
              const outer = document.createElementNS(SVG_NS, "g");
              const inner = document.createElementNS(SVG_NS, "g");
              const pathGroup = document.createElementNS(SVG_NS, "g");
              inner.appendChild(pathGroup);
              outer.appendChild(inner);
              root.appendChild(outer);
              slot = { outer, inner, pathGroup, paths: [], text: null };
              pool.push(slot);
            }
            renderPreviewSlot(slot, shapes![i]!);
          }
          for (let i = count; i < pool.length; i++) {
            const slot = pool[i];
            if (slot && slot.outer.style.display !== "none") slot.outer.style.display = "none";
          }
        },
      }),
      [],
    );

    return (
      <svg className="layer layer--ink layer--ink-draft" aria-hidden="true">
        <g ref={previewRef} />
        <path ref={strokeRef} fill={INK_COLOR} stroke="none" />
        <g ref={roughRef} />
      </svg>
    );
  }),
);
