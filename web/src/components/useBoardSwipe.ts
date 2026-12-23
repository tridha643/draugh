import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Point } from "../../../src/domain/geo";
import { fitBounds, PHONE_FIT_PADDING, screenToWorld, type Camera } from "../engine/camera";
import { GLIDE_OMEGA_KEY } from "../engine/cameraMotion";
import { cardInView, trackCardSwipe, type SwipeFrame } from "../engine/cardSwipe";
import { prefersReducedMotion } from "../engine/device";
import { tickHaptic } from "../engine/haptics";
import { touchGrabsSelection } from "../hooks/gestureTouch";
import type { CardSwipe, StartCardSwipe } from "../hooks/gestureTypes";
import type { CameraController } from "../hooks/useCameraController";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Board, Card } from "../types";

export type SwipePeek = Pick<SwipeFrame, "direction" | "target" | "willLand">;

const isSamePeek = (a: SwipePeek | null, b: SwipePeek): boolean => a?.target === b.target && a?.willLand === b.willLand && a?.direction === b.direction;

export interface BoardSwipe {
  readonly peek: SwipePeek | null;
  readonly fit: (card: Card) => Camera;
  readonly startSwipe: (heading: Camera, at: Point) => CardSwipe;
}

export function useBoardSwipe(board: Board, cam: CameraController, selection: SelectionController, swipeRef: RefObject<StartCardSwipe | null>): BoardSwipe {
  const { cards, edges } = board;
  const { viewport: view } = cam;
  const [peek, setPeek] = useState<SwipePeek | null>(null);
  const fit = (card: Card): Camera => fitBounds(card.frame, view, PHONE_FIT_PADDING, 1, cam.chromeInsetsRef.current);

  const startSwipe = (heading: Camera, start: Point): CardSwipe => {
    const from = cardInView(cards, heading, view, fit);
    const home = from ? fit(from) : heading;
    const swipe = trackCardSwipe({ cards, edges, from, home, live: cam.cameraRef.current, view, start, fit });
    let shown: SwipePeek | null = null;
    return {
      move: (at, time) => {
        const { camera, ...next } = swipe.move(at, time);
        cam.applyCamera(camera, "hold");
        if (isSamePeek(shown, next)) return;
        if (next.willLand && !shown?.willLand) tickHaptic();
        shown = next;
        setPeek(next);
      },
      end: (liftedAt) => {
        const { target, velocity } = swipe.end(liftedAt ?? 0);
        setPeek(null);
        const landing = liftedAt === null ? null : target;
        if (landing) selection.clearAllSelections({ includeEngaged: true });
        const goal = landing ? fit(landing) : home;
        if (prefersReducedMotion()) cam.glideCamera(goal);
        else cam.runCameraMotion({ kind: "glide", target: goal, velocity, omega: GLIDE_OMEGA_KEY });
      },
    };
  };

  const lockedRef = useRef<StartCardSwipe>(() => null);
  lockedRef.current = (context, event, at) => {
    const canSwipe = cards.length > 1 && event.pointerType === "touch" && (context.tool === "select" || context.state.readonly);
    const heading = cam.flightBase();
    const locked = canSwipe && cardInView(cards, heading, view, fit);
    if (!locked) return null;
    const others = { ...context, selectedCards: context.selectedCards.filter((card) => card.id !== locked.id) };
    return touchGrabsSelection(others, event.target, screenToWorld(context.camera, at), view.w) ? null : startSwipe(heading, at);
  };
  useLayoutEffect(() => {
    swipeRef.current = (...press) => lockedRef.current(...press);
    return () => {
      swipeRef.current = null;
    };
  }, [swipeRef]);

  return { peek, fit, startSwipe };
}
