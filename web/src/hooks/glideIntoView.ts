import { GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import { containsPoint } from "../engine/planeGeometry";
import type { Bounds } from "../../../src/domain/geo";
import type { CameraController } from "./useCameraController";

export function glideIntoView(camera: Pick<CameraController, "viewportWorld" | "glideToBounds">, needed: Bounds): void {
  const view = camera.viewportWorld();
  const isInView = containsPoint(view, needed) && containsPoint(view, { x: needed.x + needed.w, y: needed.y + needed.h });
  if (!isInView) camera.glideToBounds(needed, undefined, GLIDE_OMEGA_AUTO);
}
