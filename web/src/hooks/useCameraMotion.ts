import { useCallback, useEffect, useRef, useState } from "react";
import { isSafari, prefersReducedMotion } from "../engine/device";
import {
  applyWheel,
  directZoomFactor,
  isDiscreteWheel,
  snapCameraToDpr,
  wheelZoomFactor,
  type Camera,
  type WheelInput,
} from "../engine/camera";
import {
  GLIDE_OMEGA_KEY,
  retargetZoomSpring,
  stepPanInertia,
  stepSpringCamera,
  stepZoomSpring,
  ZERO_GLIDE_VELOCITY,
  type GlideVelocity,
  type PanVelocity,
  type ZoomSpring,
} from "../engine/cameraMotion";
import { createWheelMomentum, type WheelMomentum } from "../engine/wheelMomentum";
import { WHEEL_LOCK_MS } from "../engine/wheelTarget";
import type { Gesture } from "./gestureTypes";
import type { RootRect } from "./rootRect";

export type CameraMotion =
  | {
      readonly kind: "glide";
      readonly target: Camera;
      readonly velocity: GlideVelocity;
      readonly omega: number;
    }
  | { readonly kind: "zoom"; readonly spring: ZoomSpring }
  | { readonly kind: "inertia"; readonly velocity: PanVelocity };

interface UseCameraMotionOptions {
  readonly cameraRef: React.RefObject<Camera>;
  readonly rootRectRef: React.RefObject<RootRect>;
  readonly gestureRef: React.RefObject<Gesture | null>;
  readonly applyCamera: (raw: Camera, immediateCommit: boolean | "hold") => void;
  readonly onCameraMovingChange: (moving: boolean) => void;
}

interface CameraMotionController {
  readonly cancelCameraMotion: () => boolean;
  readonly stopCameraMotion: () => boolean;
  readonly runCameraMotion: (motion: CameraMotion) => void;
  readonly glideCamera: (rawTarget: Camera, omega?: number) => void;
  readonly flightBase: () => Camera;
  readonly wheelCamera: (input: WheelInput, schedule: () => void) => void;
  readonly wheelMomentum: WheelMomentum;
}

// why: a fast trackpad scroll has pixel ticks as big as a mouse wheel notch, and Safari on a Mac reports both in pixels.
function springsZoom(input: WheelInput, directZoomAtRef: React.RefObject<number>): boolean {
  const now = performance.now();
  const isTrackpad = input.deltaMode === 0 && (isSafari() || now - directZoomAtRef.current <= WHEEL_LOCK_MS);
  if (!isTrackpad && isDiscreteWheel(input) && !prefersReducedMotion()) return true;
  directZoomAtRef.current = now;
  return false;
}

export function useCameraMotion(options: UseCameraMotionOptions): CameraMotionController {
  const { cameraRef, rootRectRef, gestureRef, applyCamera, onCameraMovingChange } = options;
  const motionRef = useRef<CameraMotion | null>(null);
  const motionFrameRef = useRef<number | null>(null);
  const motionLastRef = useRef<number | null>(null);
  const [wheelMomentum] = useState(createWheelMomentum);
  const directZoomAtRef = useRef(-Infinity);

  const cancelCameraMotion = useCallback((): boolean => {
    const active = motionRef.current !== null || motionFrameRef.current !== null;
    motionRef.current = null;
    motionLastRef.current = null;
    if (motionFrameRef.current !== null) {
      cancelAnimationFrame(motionFrameRef.current);
      motionFrameRef.current = null;
    }
    return active;
  }, []);

  const stopCameraMotion = useCallback((): boolean => {
    const wasMoving = cancelCameraMotion();
    if (wasMoving) applyCamera(cameraRef.current, false);
    return wasMoving;
  }, [applyCamera, cancelCameraMotion]);
  useEffect(() => () => { cancelCameraMotion(); }, [cancelCameraMotion]);

  const stepMotion = useCallback(
    (
      motion: CameraMotion,
      dtMs: number,
    ): { readonly camera: Camera; readonly next: CameraMotion; readonly settled: boolean } => {
      if (motion.kind === "zoom") {
        const result = stepZoomSpring(motion.spring, dtMs / 1000);
        return {
          camera: result.camera,
          next: { kind: "zoom", spring: result.spring },
          settled: result.settled,
        };
      }
      if (motion.kind === "inertia") {
        const result = stepPanInertia(cameraRef.current, motion.velocity, dtMs);
        return {
          camera: result.camera,
          next: { kind: "inertia", velocity: result.velocity },
          settled: result.settled,
        };
      }
      const view = { w: rootRectRef.current.width, h: rootRectRef.current.height };
      const result = stepSpringCamera(
        cameraRef.current,
        motion.velocity,
        motion.target,
        view,
        dtMs / 1000,
        motion.omega,
      );
      return {
        camera: result.camera,
        next: { ...motion, velocity: result.velocity },
        settled: result.settled,
      };
    },
    [],
  );

  const runCameraMotion = useCallback(
    (motion: CameraMotion): void => {
      motionRef.current = motion;
      onCameraMovingChange(true);
      if (motionFrameRef.current !== null) return;
      const tick = (now: number): void => {
        const current = motionRef.current;
        if (!current) {
          cancelCameraMotion();
          return;
        }
        if (gestureRef.current) {
          stopCameraMotion();
          return;
        }
        const dtMs = motionLastRef.current === null ? 1000 / 60 : now - motionLastRef.current;
        motionLastRef.current = now;
        const { camera: next, next: rest, settled } = stepMotion(current, dtMs);
        applyCamera(next, settled ? true : "hold");
        if (settled) {
          cancelCameraMotion();
          return;
        }
        motionRef.current = rest;
        motionFrameRef.current = requestAnimationFrame(tick);
      };
      motionFrameRef.current = requestAnimationFrame(tick);
    },
    [applyCamera, cancelCameraMotion, gestureRef, onCameraMovingChange, stepMotion, stopCameraMotion],
  );

  const glideCamera = useCallback(
    (rawTarget: Camera, omega = GLIDE_OMEGA_KEY): void => {
      wheelMomentum.ignoreRest();
      const target = snapCameraToDpr(rawTarget, window.devicePixelRatio || 1);
      if (prefersReducedMotion()) {
        cancelCameraMotion();
        applyCamera(target, true);
        return;
      }
      const previous = motionRef.current;
      const velocity = previous?.kind === "glide" ? previous.velocity : ZERO_GLIDE_VELOCITY;
      runCameraMotion({ kind: "glide", target, velocity, omega });
    },
    [applyCamera, cancelCameraMotion, runCameraMotion, wheelMomentum],
  );

  const flightBase = useCallback((): Camera => {
    const current = motionRef.current;
    return current?.kind === "glide" ? current.target : cameraRef.current;
  }, []);

  const wheelCamera = useCallback(
    (input: WheelInput, schedule: () => void): void => {
      if (input.ctrlKey || input.metaKey) {
        const springs = springsZoom(input, directZoomAtRef);
        const current = motionRef.current;
        const existingSpring = current?.kind === "zoom" ? current.spring : null;
        // why: a direct tick joins a running spring, because cancelling it would drop the zoom it still owes.
        if (existingSpring || springs) {
          const factor = springs ? wheelZoomFactor(input) : directZoomFactor(input);
          const spring = retargetZoomSpring(cameraRef.current, existingSpring, input, factor);
          runCameraMotion({ kind: "zoom", spring });
          return;
        }
      }
      cancelCameraMotion();
      cameraRef.current = applyWheel(cameraRef.current, input);
      schedule();
    },
    [cancelCameraMotion, runCameraMotion],
  );

  return { cancelCameraMotion, stopCameraMotion, runCameraMotion, glideCamera, flightBase, wheelCamera, wheelMomentum };
}
