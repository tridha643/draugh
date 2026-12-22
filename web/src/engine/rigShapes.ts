import type { Outline, Bounds, Point } from "../../../src/domain/geo";
import type { ArrowStyle, ClockwiseRadians, FillStyle, InkPoint, LineStyle, RoughKind, TextStyle } from "../types";
import type { LineRouting } from "../../../src/domain/board-values";

export interface RigStyle {
  readonly rotation?: ClockwiseRadians;
  readonly color?: string;
  readonly strokeWidth?: number;
  readonly fillStyle?: FillStyle;
  readonly opacity?: number;
}

interface RigShapeBase extends RigStyle {
  readonly id: string;
  readonly seed: number;
}

export type RigStrokeShape = RigShapeBase & {
  readonly kind: "stroke";
  readonly points: readonly InkPoint[];
  readonly highlighter?: boolean;
  readonly size: number;
};

export type RigRoughShape = RigShapeBase & LineStyle & TextStyle & {
  readonly kind: RoughKind;
  readonly label?: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly curve?: Point;
  readonly routing?: LineRouting;
  readonly strokeStyle?: ArrowStyle;
};

export type RigTextShape = RigShapeBase & TextStyle & {
  readonly kind: "text";
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly size: number;

};

export type RigShape = RigStrokeShape | RigRoughShape | RigTextShape;
export type RigLineShape = RigRoughShape & { readonly kind: "line" | "arrow" };

export interface RigItem {
  readonly id: string;
  readonly frame: Bounds;
  readonly kind?: string;
}

export function onlyShape<S extends RigShape>(cards: readonly RigItem[], shapes: readonly S[]): S | undefined {
  return cards.length === 0 && shapes.length === 1 ? shapes[0] : undefined;
}

export function isClosedShape(
  shape: RigShape,
): shape is RigRoughShape & { kind: Outline } {
  return "x1" in shape && !isLineShape(shape);
}

export function isLineShape(shape: RigShape): shape is RigLineShape {
  return shape.kind === "line" || shape.kind === "arrow";
}
