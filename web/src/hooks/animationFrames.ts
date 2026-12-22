import type { FrameClock } from "../engine/frameBatch";

export const ANIMATION_FRAMES: FrameClock = {
  request: (run) => requestAnimationFrame(run),
  cancel: (handle) => cancelAnimationFrame(handle),
};
