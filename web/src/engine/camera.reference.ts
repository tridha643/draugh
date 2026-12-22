/** Closed-form camera math that tests check `screenToWorld` and `stepPanInertia` against. */
import type { Point } from "../../../src/domain/geo";
import { PAN_DECELERATION, type Camera } from "./camera";

export const worldToScreen = (cam: Camera, p: Point): Point => ({ x: p.x * cam.z + cam.x, y: p.y * cam.z + cam.y });

/** Total distance (px) a fling at `speed` px/s coasts before stopping: `v / (1000 * -ln(rate))`. */
export const flingDistance = (speed: number, rate = PAN_DECELERATION): number => speed / (1000 * -Math.log(rate));
