import { useCallback, useEffect, useRef, useState } from "react";
import type { MinimapHandle } from "../components/Minimap";
import { cameraTransform, IDENTITY, snapCameraToDpr, type Camera } from "../engine/camera";
import { saveCamera } from "../engine/savedCamera";
import { createLiveZoom, type LiveZoom } from "../engine/liveZoom";

export const CAMERA_SETTLE_MS = 120;
const CAMERA_SAVE_MS = 150;

interface UseAppliedCameraOptions {
  readonly boardId: string;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly minimapRef: React.RefObject<MinimapHandle | null>;
  readonly zoomTextRef: React.RefObject<HTMLButtonElement | null>;
  readonly onCameraMovingChange: (moving: boolean) => void;
}

interface AppliedCamera {
  readonly camera: Camera;
  readonly cameraRef: React.RefObject<Camera>;
  readonly cameraRestoredRef: React.RefObject<boolean>;
  readonly liveZoom: LiveZoom;
  readonly applyCamera: (raw: Camera, immediateCommit: boolean | "hold") => void;
}

function clearTimer(timerRef: React.RefObject<ReturnType<typeof setTimeout> | null>): void {
  if (timerRef.current !== null) clearTimeout(timerRef.current);
  timerRef.current = null;
}

export function useAppliedCamera(options: UseAppliedCameraOptions): AppliedCamera {
  const { boardId, worldRef, minimapRef, zoomTextRef, onCameraMovingChange } = options;

  const [camera, setCameraState] = useState<Camera>(IDENTITY);
  const cameraRef = useRef<Camera>(IDENTITY);
  const cameraSettleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraRestoredRef = useRef(false);
  const [liveZoom] = useState(() => createLiveZoom(IDENTITY.z));

  const lastWrittenZRef = useRef<number>(IDENTITY.z);
  const lastZoomPctRef = useRef<number>(Math.round(IDENTITY.z * 100));

  const flushCameraDom = useCallback(
    (nextCamera: Camera, commitZoomVar: boolean) => {
      const world = worldRef.current;
      if (world) {
        world.style.transform = cameraTransform(nextCamera);
        if (commitZoomVar && nextCamera.z !== lastWrittenZRef.current) {
          world.style.setProperty("--z", String(nextCamera.z));
          lastWrittenZRef.current = nextCamera.z;
        }
      }
      liveZoom.set(nextCamera.z);
      minimapRef.current?.syncCamera(nextCamera);
      const zoomButton = zoomTextRef.current;
      if (zoomButton) {
        const percent = Math.round(nextCamera.z * 100);
        if (percent !== lastZoomPctRef.current) {
          lastZoomPctRef.current = percent;
          zoomButton.textContent = `${percent}%`;
        }
      }
    },
    [liveZoom, minimapRef, worldRef, zoomTextRef],
  );

  const applyCamera = useCallback(
    (raw: Camera, immediateCommit: boolean | "hold") => {
      const next =
        immediateCommit === true ? snapCameraToDpr(raw, window.devicePixelRatio || 1) : raw;
      cameraRef.current = next;
      flushCameraDom(next, immediateCommit === true);

      if (cameraRestoredRef.current) {
        clearTimer(cameraSaveRef);
        cameraSaveRef.current = setTimeout(() => {
          cameraSaveRef.current = null;
          saveCamera(cameraRef.current, boardId);
        }, CAMERA_SAVE_MS);
      }

      if (immediateCommit === "hold") {
        clearTimer(cameraSettleRef);
        onCameraMovingChange(true);
        return;
      }

      if (immediateCommit) {
        clearTimer(cameraSettleRef);
        onCameraMovingChange(false);
        setCameraState(next);
        return;
      }

      onCameraMovingChange(true);
      clearTimer(cameraSettleRef);
      cameraSettleRef.current = setTimeout(() => {
        cameraSettleRef.current = null;
        const settled = snapCameraToDpr(cameraRef.current, window.devicePixelRatio || 1);
        cameraRef.current = settled;
        flushCameraDom(settled, true);
        onCameraMovingChange(false);
        setCameraState(settled);
      }, CAMERA_SETTLE_MS);
    },
    [boardId, flushCameraDom, onCameraMovingChange],
  );

  useEffect(() => {
    const flushCameraSave = (): void => {
      if (cameraSaveRef.current === null) return;
      clearTimeout(cameraSaveRef.current);
      cameraSaveRef.current = null;
      saveCamera(cameraRef.current, boardId);
    };
    window.addEventListener("pagehide", flushCameraSave);
    return () => {
      window.removeEventListener("pagehide", flushCameraSave);
      flushCameraSave();
      if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
    };
  }, [boardId]);

  return { camera, cameraRef, cameraRestoredRef, liveZoom, applyCamera };
}
