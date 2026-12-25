import type { PointerEvent as ReactPointerEvent } from "react";
import { prefersReducedMotion } from "../engine/device";
import { MIN_FLING_PX_PER_S } from "../engine/cameraMotion";
import { panBy, pinchCamera } from "../engine/camera";
import { trackVelocity } from "../engine/spring";
import type { Point } from "../../../src/domain/geo";
import { NO_HITS } from "./emptyCollections";
import { PINCH_PREEMPTS, type CardSwipe, type Gesture, type GestureOf } from "./gestureTypes";
import { FLING_STALE_MS } from "./pointerThresholds";
import type { GestureRuntime } from "./gestureRuntime";
import { withinTapSlop } from "./gestureTouch";

const canPreempt = (current: Gesture | null): boolean =>
  !current || PINCH_PREEMPTS.has(current.kind) || (current.kind === "move" && !current.moved);

export function startPinch(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): boolean {
  const {
    gestureRef,
    touchesRef,
    panFrame,
    capturePointer,
    beginGesture,
    showSnap,
    activeInkRef,
    selectionOverlayRef,
    cameraRef,
  } = run;
  const current = gestureRef.current;
  const [first, second, third] = touchesRef.current;
  if (!first || !second || third || !canPreempt(current)) return false;
  capturePointer(event.pointerId);
  event.preventDefault();
  panFrame.cancel();
  if (current?.kind === "pan") current.swipe?.end(null);
  activeInkRef.current?.setDraft(null);
  if (selectionOverlayRef.current) {
    selectionOverlayRef.current.setMarquee(null);
    selectionOverlayRef.current.setLasso(null);
  }
  showSnap(NO_HITS);
  beginGesture({
    kind: "pinch",
    start: cameraRef.current,
    ids: [first[0], second[0]],
    from: [first[1], second[1]],
  });
  return true;
}

export function startPan(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>, screen: Point, tapAt?: Point, swipe?: CardSwipe | null): void {
  const isTouch = event.pointerType === "touch";
  // why: cancelling a touch keeps focus, so tapping the Board would not finish a note.
  if (!isTouch) event.preventDefault();
  run.beginGesture({
    kind: "pan",
    last: screen,
    xs: [{ t: event.timeStamp, x: screen.x }],
    ys: [{ t: event.timeStamp, x: screen.y }],
    velocity: { x: 0, y: 0 },
    at: event.timeStamp,
    swipe,
    ...(isTouch && tapAt ? { tapUntilMoved: { event, world: tapAt } } : {}),
  });
}

export function movePinch(run: GestureRuntime, gesture: GestureOf["pinch"]): void {
  const { touchesRef, panFrame, cameraRef } = run;
  const [idA, idB] = gesture.ids;
  const pointA = touchesRef.current.get(idA);
  const pointB = touchesRef.current.get(idB);
  if (!pointA || !pointB) return;
  cameraRef.current = pinchCamera(gesture.start, gesture.from, [pointA, pointB]);
  panFrame.schedule();
}

export function movePan(
  run: GestureRuntime,
  gesture: GestureOf["pan"],
  event: ReactPointerEvent<HTMLDivElement>,
  screen: Point,
): void {
  if (gesture.tapUntilMoved && withinTapSlop(screen, gesture.last)) return;
  gesture.tapUntilMoved = undefined;
  if (gesture.swipe) return gesture.swipe.move(screen, event.timeStamp);
  const { cameraRef } = run;
  cameraRef.current = panBy(
    cameraRef.current,
    screen.x - gesture.last.x,
    screen.y - gesture.last.y,
  );
  run.panFrame.schedule();
  gesture.last = screen;
  const vx = trackVelocity(gesture.xs, { t: event.timeStamp, x: screen.x });
  const vy = trackVelocity(gesture.ys, { t: event.timeStamp, x: screen.y });
  gesture.xs = vx.samples;
  gesture.ys = vy.samples;
  gesture.velocity = { x: vx.velocity, y: vy.velocity };
  gesture.at = event.timeStamp;
}

export function finishPan(
  run: GestureRuntime,
  gesture: GestureOf["pan"],
  event: ReactPointerEvent<HTMLDivElement>,
): void {
  const { cameraRef, applyCamera, runCameraMotion } = run;
  run.panFrame.cancel();
  if (gesture.swipe) return gesture.swipe.end(event.timeStamp);
  const shouldCoast =
    event.timeStamp - gesture.at <= FLING_STALE_MS &&
    Math.hypot(gesture.velocity.x, gesture.velocity.y) >= MIN_FLING_PX_PER_S &&
    !prefersReducedMotion();
  if (shouldCoast) {
    applyCamera(cameraRef.current, "hold");
    runCameraMotion({ kind: "inertia", velocity: gesture.velocity });
  } else {
    applyCamera(cameraRef.current, true);
  }
}
