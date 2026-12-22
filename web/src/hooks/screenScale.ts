import { useSyncExternalStore } from "react";
import type { Camera } from "../engine/camera";
import type { LiveZoom } from "../engine/liveZoom";
import type { Bounds } from "../../../src/domain/geo";

export const EDGE_TOOLBAR_GAP_PX = 12;
export const ZOOM_FAR = 0.45;

export function useZoomedOut(liveZoom: LiveZoom, settledZoom: number): boolean {
  const liveFar = useSyncExternalStore(liveZoom.subscribe, () => liveZoom.get() < ZOOM_FAR);
  return liveFar || settledZoom < ZOOM_FAR;
}

export function worldToScreenBox(bounds: Bounds, camera: Camera): Bounds {
  return {
    x: bounds.x * camera.z + camera.x,
    y: bounds.y * camera.z + camera.y,
    w: bounds.w * camera.z,
    h: bounds.h * camera.z,
  };
}
