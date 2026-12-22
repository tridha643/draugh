import type { Point } from "../../../src/domain/geo";
import { isObj, type Loose } from "./loose";
import { isFiniteNumber, readString, toArray } from "./server-sync/wireFields";

export const ORIGIN = { x: 0, y: 0 };
export const looseObjects = (v: unknown): Loose[] => toArray(v).filter(isObj);
export const looseString = (v: unknown) => readString(v, "");
export const byIndex = (a: Loose, b: Loose) => (looseString(a.index) < looseString(b.index) ? -1 : looseString(a.index) > looseString(b.index) ? 1 : 0);

export function requireNumber(v: unknown, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (!isFiniteNumber(v)) throw Error("Invalid coordinates in .tldr file");
  return v;
}

export function requirePoint(v: unknown): Point {
  if (!isObj(v)) throw Error("Invalid point in .tldr file");
  return { x: requireNumber(v.x), y: requireNumber(v.y) };
}
