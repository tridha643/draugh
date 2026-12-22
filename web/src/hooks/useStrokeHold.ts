import { useCallback, useEffect, useRef } from "react";
import { penRest, type PenRest } from "../engine/gesture";
import type { Point } from "../../../src/domain/geo";
import { isShapeBigEnough } from "./gestureDraw";
import type { CameraController } from "./useCameraController";
import type { CanvasRefs } from "./canvasGestureOptions";
import type { GestureOf } from "./gestureTypes";

export interface StrokeHold {
  readonly cancelHold: () => void;
  readonly trackHold: (gesture: GestureOf["draw"], screen: Point) => void;
}

const keepFreehandInk = (): void => {};

export function useStrokeHold(
  cameraRef: CameraController["cameraRef"],
  activeInkRef: CanvasRefs["activeInkRef"],
): StrokeHold {
  const restRef = useRef<PenRest | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHold = useCallback(() => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    restRef.current = null;
  }, []);
  useEffect(() => cancelHold, [cancelHold]);

  const trackHold = (gesture: GestureOf["draw"], screen: Point): void => {
    const rest = penRest(restRef.current, screen, gesture.points.length);
    if (rest === restRef.current) return;
    cancelHold();
    gesture.snapped = undefined;
    if (!rest) return;
    restRef.current = rest;
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      void import("../engine/shapeRecognizer").then(({ recognizeShape }) => {
        if (restRef.current !== rest) return;
        const recognized = recognizeShape(gesture.points.slice(0, rest.samples));
        if (!recognized) return;
        const shape = { id: gesture.id, seed: gesture.seed, ...recognized };
        if (!isShapeBigEnough(shape, cameraRef.current.z)) return;
        gesture.snapped = shape;
        activeInkRef.current?.setDraft(shape);
      }, keepFreehandInk);
    }, 500);
  };

  return { cancelHold, trackHold };
}
