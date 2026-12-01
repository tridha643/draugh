import { getStroke } from "perfect-freehand";
import { forwardRef, memo, useEffect, useImperativeHandle, useRef, type ReactElement } from "react";
import { outlinePath } from "../primitives/InkLayer";

/** Trail lifetime: each sample fades out this long after it was drawn, so a resting pointer clears in ~650ms. */
export const LASER_LIFE_MS = 650;

interface LaserSample {
  readonly x: number;
  readonly y: number;
  readonly t: number;
}

export interface LaserOverlayHandle {
  push(x: number, y: number): void;
}

/**
 * Screen-space laser pointer. Samples live in a ref and a requestAnimationFrame loop rewrites one SVG path,
 * so movement never commits React. Nothing here touches the board, ink, or undo history.
 */
export const LaserOverlay = memo(
  forwardRef<LaserOverlayHandle>(function LaserOverlay(_props, ref): ReactElement {
    const svgRef = useRef<SVGSVGElement>(null);
    const pathRef = useRef<SVGPathElement>(null);
    const samples = useRef<LaserSample[]>([]);
    const frame = useRef<number | null>(null);

    useEffect(
      () => () => {
        if (frame.current !== null) cancelAnimationFrame(frame.current);
      },
      [],
    );

    useImperativeHandle(ref, () => {
      const tick = (): void => {
        const svg = svgRef.current;
        const path = pathRef.current;
        const list = samples.current;
        const now = performance.now();
        while (list.length > 0 && now - (list[0]?.t ?? 0) > LASER_LIFE_MS) list.shift();
        if (!svg || !path || list.length === 0) {
          path?.removeAttribute("d");
          if (svg) delete svg.dataset.active;
          frame.current = null;
          return;
        }
        const input = list.map((s) => [s.x, s.y, Math.max(0.04, 1 - (now - s.t) / LASER_LIFE_MS)]);
        const outline = getStroke(input, { size: 10, thinning: 0.85, smoothing: 0.6, streamline: 0.3, simulatePressure: false, last: true });
        const newest = list[list.length - 1]?.t ?? now;
        path.setAttribute("d", outlinePath(outline));
        path.style.opacity = String(Math.max(0, 1 - (now - newest) / LASER_LIFE_MS));
        svg.dataset.active = "true";
        frame.current = requestAnimationFrame(tick);
      };
      return {
        push(x: number, y: number) {
          samples.current.push({ x, y, t: performance.now() });
          frame.current ??= requestAnimationFrame(tick);
        },
      };
    }, []);

    return (
      <svg ref={svgRef} className="laser" aria-hidden="true">
        <path ref={pathRef} className="laser__trail" />
      </svg>
    );
  }),
);
