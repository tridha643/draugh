import type { Point } from "../../../../src/domain/geo";
import { samePoint } from "../planeGeometry";

export function sameList<T>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
  same: (left: T, right: T) => boolean,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (!same(left[index]!, right[index]!)) return false;
  }
  return true;
}

export const sameValue = (left: string, right: string): boolean => left === right;

export function sameOptionalPoint(left: Point | undefined, right: Point | undefined): boolean {
  if (left === right) return true;
  return left !== undefined && right !== undefined && samePoint(left, right);
}
