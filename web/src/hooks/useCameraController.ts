import { useCallback, useRef, useState } from "react";
import type { MinimapHandle } from "../components/Minimap";
import { resetZoom, zoomStep, type Camera, type Viewport } from "../engine/camera";
import type { LiveZoom } from "../engine/liveZoom";
import type { Board } from "../types";
import type { Gesture } from "./gestureTypes";
import type { RootRect } from "./rootRect";
import { useAppliedCamera } from "./useAppliedCamera";
import { useCameraFraming, type CameraFraming } from "./useCameraFraming";
import { useCameraMotion, type CameraMotion } from "./useCameraMotion";
import { useViewportInput } from "./useViewportInput";

export interface UseCameraControllerOptions {
  readonly boardId: string;
  readonly sidebarOpen: boolean;
  readonly activityOpen: boolean;
  readonly timelineOpen: boolean;
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly minimapRef: React.RefObject<MinimapHandle | null>;
  readonly zoomTextRef: React.RefObject<HTMLButtonElement | null>;
  readonly gestureRef: React.RefObject<Gesture | null>;
  readonly onCameraMovingChange: (moving: boolean) => void;
  readonly setInstantUi: (instant: boolean) => void;
  readonly getPresentBoard: () => Board;
}

export interface CameraController extends CameraFraming {
  readonly camera: Camera;
  readonly cameraRef: React.MutableRefObject<Camera>;
  readonly viewport: Viewport;
  readonly rootRectRef: React.MutableRefObject<RootRect>;
  readonly liveZoom: LiveZoom;
  readonly applyCamera: (raw: Camera, immediateCommit: boolean | "hold") => void;
  readonly glideCamera: (rawTarget: Camera, omega?: number) => void;
  readonly stopCameraMotion: () => void;
  readonly runCameraMotion: (motion: CameraMotion) => void;
  readonly flightBase: () => Camera;
  readonly onMinimapCamera: (camera: Camera, commit: boolean) => void;
  readonly onMinimapWheel: (event: WheelEvent) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomReset: () => void;
}

export function useCameraController(options: UseCameraControllerOptions): CameraController {
  const {
    boardId,
    sidebarOpen,
    activityOpen,
    timelineOpen,
    rootRef,
    worldRef,
    minimapRef,
    zoomTextRef,
    gestureRef,
    onCameraMovingChange,
    setInstantUi,
    getPresentBoard,
  } = options;

  const rootRectRef = useRef<RootRect>({
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const [viewport, setViewport] = useState<Viewport>(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const { camera, cameraRef, cameraRestoredRef, liveZoom, applyCamera } = useAppliedCamera({
    boardId,
    worldRef,
    minimapRef,
    zoomTextRef,
    onCameraMovingChange,
  });
  const { cancelCameraMotion, stopCameraMotion, runCameraMotion, glideCamera, flightBase, wheelCamera } =
    useCameraMotion({ cameraRef, rootRectRef, gestureRef, applyCamera, onCameraMovingChange });
  const framing = useCameraFraming({
    boardId,
    sidebarOpen,
    activityOpen,
    timelineOpen,
    viewport,
    cameraRef,
    rootRectRef,
    cameraRestoredRef,
    applyCamera,
    glideCamera,
    getPresentBoard,
  });

  const minimapWheelRef = useRef<(event: WheelEvent) => void>(() => undefined);
  const onMinimapWheel = useCallback((event: WheelEvent) => minimapWheelRef.current(event), []);

  const onMinimapCamera = useCallback(
    (nextCamera: Camera, commit: boolean) => {
      cancelCameraMotion();
      applyCamera(nextCamera, commit || "hold");
    },
    [applyCamera, cancelCameraMotion],
  );

  const onZoomIn = useCallback(() => {
    setInstantUi(false);
    glideCamera(zoomStep(flightBase(), viewportRef.current, 1));
  }, [flightBase, glideCamera, setInstantUi]);

  const onZoomOut = useCallback(() => {
    setInstantUi(false);
    glideCamera(zoomStep(flightBase(), viewportRef.current, -1));
  }, [flightBase, glideCamera, setInstantUi]);

  const onZoomReset = useCallback(() => {
    setInstantUi(false);
    glideCamera(resetZoom(flightBase(), viewportRef.current));
  }, [flightBase, glideCamera, setInstantUi]);

  useViewportInput({
    rootRef,
    rootRectRef,
    cameraRef,
    minimapWheelRef,
    setViewport,
    getPresentBoard,
    applyCamera,
    cancelCameraMotion,
    wheelCamera,
  });

  return {
    ...framing,
    camera,
    cameraRef,
    viewport,
    rootRectRef,
    liveZoom,
    applyCamera,
    glideCamera,
    stopCameraMotion,
    runCameraMotion,
    flightBase,
    onMinimapCamera,
    onMinimapWheel,
    onZoomIn,
    onZoomOut,
    onZoomReset,
  };
}
