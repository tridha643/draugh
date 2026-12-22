import type { Palette } from "./board-values.ts";

export const FULL_SNAPSHOT_SCALE = 2;
export const SNAPSHOT_SCALES = [0.3, 0.5, 1, FULL_SNAPSHOT_SCALE] as const;
export type SnapshotScale = (typeof SNAPSHOT_SCALES)[number];

export interface SnapshotView {
  readonly palette?: Palette | undefined;
  readonly scale?: SnapshotScale | undefined;
  readonly size?: { readonly w: number; readonly h: number } | undefined;
}

export const snapshotScaleFor = (pixelsPerUnit: number): SnapshotScale =>
  SNAPSHOT_SCALES.find((scale) => scale * 1.01 >= pixelsPerUnit) ?? FULL_SNAPSHOT_SCALE;
