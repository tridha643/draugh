import type { Point } from "../../../src/domain/geo";

export interface RootRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function pointInRoot(rect: RootRect, clientX: number, clientY: number): Point {
  return { x: clientX - rect.left, y: clientY - rect.top };
}
