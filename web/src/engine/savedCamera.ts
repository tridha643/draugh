import { type Camera, MIN_ZOOM, MAX_ZOOM } from "./camera";

export const cameraKey = (board: string): string => (board === "main" ? "desk.camera" : `desk.camera.${board}`);

export function parseSavedCamera(raw: string | null): Camera | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null) return null;
    const { x, y, zoom } = v as Record<string, unknown>;
    const ok = [x, y, zoom].every((n) => typeof n === "number" && Number.isFinite(n));
    return ok && (zoom as number) >= MIN_ZOOM && (zoom as number) <= MAX_ZOOM ? { x: x as number, y: y as number, z: zoom as number } : null;
  } catch {
    return null;
  }
}

export function loadSavedCamera(board: string): Camera | null {
  try {
    return parseSavedCamera(localStorage.getItem(cameraKey(board)));
  } catch {
    return null;
  }
}

export function saveCamera(cam: Camera, board: string): void {
  try {
    localStorage.setItem(cameraKey(board), JSON.stringify({ x: cam.x, y: cam.y, zoom: cam.z }));
  } catch {}
}
