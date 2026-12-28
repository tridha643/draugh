import type { InkPoint } from "../../types";
import type { Point } from "../../../../src/domain/geo";
import { isObj } from "../loose";

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function readNumber(value: unknown, fallback: number): number {
  return isFiniteNumber(value) ? value : fallback;
}

export function readString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function pickFrom<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

export function isInkPoint(point: unknown): point is InkPoint {
  return Array.isArray(point) && point.length === 3 && point.every(isFiniteNumber);
}

export function isPoint(value: unknown): value is Point {
  return isObj(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

export function optionalStringField<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === "string" ? ({ [key]: value } as Record<K, string>) : {};
}

export function optionalNumberField<K extends string>(key: K, value: unknown): Partial<Record<K, number>> {
  return isFiniteNumber(value) ? ({ [key]: value } as Record<K, number>) : {};
}

export function savedId(output: unknown): string | null {
  return isObj(output) && typeof output.id === "string" ? output.id : null;
}
