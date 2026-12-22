import { InkText, textLayout } from "./InkText";
import { memo, type ReactElement } from "react";
import { createInkPathCache, inkPathOrigin, localizeInkShape } from "../engine/inkPathCache";
import { fillStyleOf, strokeStyleOf } from "../engine/inkStyle";
import { lineRouting } from "../engine/lineRouting";
import { inkShapeBounds as rigShapeBounds } from "../engine/inkShapeBounds";
import type { Point } from "../../../src/domain/geo";
import type { InkShape } from "../types";
import { freehandPath, HIGHLIGHT_OPACITY } from "./inkStrokePath";
import { type RoughPath, computeRoughPaths, INK_COLOR, ROUGH_STYLE, roughStrokeWidth } from "./roughInkPaths";

const PATH_CACHE_CAPACITY = 2048;
const roughCache = createInkPathCache<RoughPath[]>(PATH_CACHE_CAPACITY);
const strokeCache = createInkPathCache<string>(PATH_CACHE_CAPACITY);

export function translateTransform(origin: Point): string | undefined {
  return origin.x === 0 && origin.y === 0 ? undefined : `translate(${origin.x} ${origin.y})`;
}

function roughPaths(shape: Extract<InkShape, { x1: number }>): RoughPath[] {
  return roughCache.get(shape, () => computeRoughPaths(localizeInkShape(shape)));
}

function ShapeBody({ shape }: { readonly shape: InkShape }): ReactElement {
  if (shape.kind === "stroke") {
    const origin = inkPathOrigin(shape);
    return (
      <path
        d={strokeCache.get(shape, () => freehandPath(localizeInkShape(shape)))}
        transform={translateTransform(origin)}
        fill={INK_COLOR}
        stroke="none"
        opacity={shape.highlighter ? HIGHLIGHT_OPACITY : undefined}
      />
    );
  }
  const label = textLayout(shape);
  if (shape.kind === "text") return <InkText layout={label!} />;
  const origin = inkPathOrigin(shape);
  return (
    <>
      <g transform={translateTransform(origin)}>
        {roughPaths(shape).map((p, i) => {
          const s = ROUGH_STYLE[p.kind];
          const width = p.kind === "stroke" || p.kind === "detail" ? roughStrokeWidth(shape) : s.width;
          return <path key={i} d={p.d} fill={s.fill} stroke={s.stroke} strokeWidth={width} strokeDasharray={p.dash} strokeDashoffset={p.dashOffset} strokeLinecap="round" strokeLinejoin="round" opacity={s.opacity} />;
        })}
      </g>
      {label && <InkText layout={label} />}
    </>
  );
}

export function inkRotateTransform(shape: InkShape): string | undefined {
  const rad = shape.rotation ?? 0;
  if (rad === 0) return undefined;
  const b = rigShapeBounds(shape);
  return `rotate(${(rad * 180) / Math.PI} ${b.x + b.w / 2} ${b.y + b.h / 2})`;
}

export const inkColorOf = (shape: InkShape): string | undefined => (shape.color && shape.color !== "currentColor" ? shape.color : undefined);

export const InkShapeView = memo(function InkShapeView({ shape }: { readonly shape: InkShape }): ReactElement | null {
  const color = inkColorOf(shape);
  return (
    <g
      data-ink-id={shape.id}
      data-ink-kind={shape.kind}
      data-fill-style={shape.kind === "stroke" || shape.kind === "text" ? undefined : fillStyleOf(shape)}
      data-routing={shape.kind === "line" || shape.kind === "arrow" ? lineRouting(shape) : undefined}
      data-stroke-style={"x1" in shape ? strokeStyleOf(shape) : undefined}
      style={color ? { color } : undefined}
      opacity={shape.opacity === undefined || shape.opacity === 1 ? undefined : shape.opacity}
    >
      <g transform={inkRotateTransform(shape)}>
        <ShapeBody shape={shape} />
      </g>
    </g>
  );
});
