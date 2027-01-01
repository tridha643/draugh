import { growLabel } from "../../../src/domain/text-fonts";
import type { ArrowStyle, FillStyle, LineStyle, TextStyle } from "../types";
import { type RigStyle, type RigRoughShape, type RigShape, isLineShape } from "./rigShapes";

export interface RigStylePatch extends RigStyle, TextStyle, Pick<LineStyle,"arrowheadStart"|"arrowheadEnd"> {
  readonly highlighter?: boolean;
  readonly label?: string;
}

export function strokeStyleOf(shape: RigRoughShape): ArrowStyle {
  if (shape.strokeStyle) return shape.strokeStyle;
  return isLineShape(shape) || shape.kind === "rect" || shape.kind === "diamond" || shape.kind === "ellipse" ? "sketchy" : "smooth";
}

function definedTextStyle({ fontFamily, align, verticalAlign, labelColor, richText, autoSize }: TextStyle): TextStyle {
  return Object.fromEntries(
    Object.entries({ fontFamily, align, verticalAlign, labelColor, richText, autoSize }).filter(([, v]) => v !== undefined),
  );
}

const definedArrowheads = ({ arrowheadStart, arrowheadEnd }: LineStyle): LineStyle => ({
  ...(arrowheadStart && { arrowheadStart }),
  ...(arrowheadEnd && { arrowheadEnd }),
});

export function restyleShape<S extends RigShape>(shape: S, patch: RigStylePatch): S {
  const { fillStyle, arrowheadStart, arrowheadEnd, highlighter, label, fontFamily, align, verticalAlign, labelColor, richText, autoSize, ...shared } = patch;
  const styled = { ...shape, ...shared };
  if (styled.kind === "stroke") return highlighter === undefined ? styled : { ...styled, highlighter };
  const textStyle = definedTextStyle({ fontFamily, align, verticalAlign, labelColor, richText, autoSize });
  if (styled.kind === "text") return { ...styled, ...textStyle };
  const rough: RigRoughShape = styled;
  const updated = {
    ...rough,
    ...((rough.label || label !== undefined) && textStyle),
    ...(label !== undefined && { label }),
  };
  if (isLineShape(rough)) return { ...styled, ...updated, ...definedArrowheads({ arrowheadStart, arrowheadEnd }) };
  return { ...styled, ...growLabel({ ...updated, ...(fillStyle && { fillStyle }) }) };
}

export function fillStyleOf(shape: RigRoughShape): FillStyle {
  return shape.fillStyle ?? (shape.kind === "note" ? "solid" : "none");
}

export function isFilled(shape: RigShape): boolean {
  if (shape.kind === "stroke" || shape.kind === "text") return false;
  return fillStyleOf(shape) !== "none";
}
