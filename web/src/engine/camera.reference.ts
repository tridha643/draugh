import type { Point } from "../../../src/domain/geo";
import { PAN_SPEED_KEPT_PER_MS } from "./cameraMotion";
import type { Camera } from "./camera";

export const worldToScreen = (cam: Camera, p: Point): Point => ({ x: p.x * cam.z + cam.x, y: p.y * cam.z + cam.y });

export const flingDistance = (speed: number, rate = PAN_SPEED_KEPT_PER_MS): number => speed / (1000 * -Math.log(rate));
