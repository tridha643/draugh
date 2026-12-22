import { useCallback, useLayoutEffect, useRef } from "react";
import { fitBounds, PHONE_FIT_PADDING, phoneInsets, screenToWorld, type Camera, type Viewport, type ViewportInsets } from "../engine/camera";
import { loadSavedCamera } from "../engine/savedCamera";
import { normalizeRect } from "../engine/planeGeometry";
import { DRAWER_MAX_PX } from "../engine/workspace";
import type { Board } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { boardBounds } from "./boardBounds";
import { pointInRoot, type RootRect } from "./rootRect";

const SIDEBAR_INSET_PX = 260;
const ACTIVITY_INSET_PX = 320;

interface UseCameraFramingOptions {
  readonly boardId: string;
  readonly sidebarOpen: boolean;
  readonly activityOpen: boolean;
  readonly timelineOpen: boolean;
  readonly viewport: Viewport;
  readonly cameraRef: React.RefObject<Camera>;
  readonly rootRectRef: React.RefObject<RootRect>;
  readonly cameraRestoredRef: React.RefObject<boolean>;
  readonly applyCamera: (raw: Camera, immediateCommit: boolean | "hold") => void;
  readonly glideCamera: (rawTarget: Camera, omega?: number) => void;
  readonly getPresentBoard: () => Board;
}

export interface CameraFraming {
  readonly chromeInsetsRef: React.MutableRefObject<ViewportInsets>;
  readonly fit: () => void;
  readonly glideToBounds: (bounds: Bounds, pad?: number, omega?: number) => void;
  readonly snapToBounds: (bounds: Bounds, pad?: number) => void;
  readonly restoreCamera: (board: Board) => void;
  readonly revealFrame: (frame: Bounds) => void;
  readonly viewportWorld: () => Bounds;
  readonly viewCenter: () => Point;
  readonly localPoint: (event: { clientX: number; clientY: number }) => Point;
}

export function useCameraFraming(options: UseCameraFramingOptions): CameraFraming {
  const {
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
  } = options;
  const phone = phoneInsets(viewport);
  const phonePaddingRef = useRef<number | undefined>(undefined);
  phonePaddingRef.current = phone ? PHONE_FIT_PADDING : undefined;
  const chromeInsetsRef = useRef<ViewportInsets>({});
  chromeInsetsRef.current = {
    left: sidebarOpen && viewport.w > DRAWER_MAX_PX ? SIDEBAR_INSET_PX : 0,
    right: (activityOpen || timelineOpen) && viewport.w > 760 ? ACTIVITY_INSET_PX : 0,
    ...phone,
  };

  const snapToBounds = useCallback(
    (bounds: Bounds, pad?: number) => {
      const rect = rootRectRef.current;
      if (rect.width <= 0 || rect.height <= 0) return;
      applyCamera(
        fitBounds(bounds, { w: rect.width, h: rect.height }, phonePaddingRef.current ?? pad, 1, chromeInsetsRef.current),
        true,
      );
    },
    [applyCamera],
  );

  const glideToBounds = useCallback(
    (bounds: Bounds, pad?: number, omega?: number) => {
      const rect = rootRectRef.current;
      if (rect.width <= 0 || rect.height <= 0) return;
      glideCamera(
        fitBounds(bounds, { w: rect.width, h: rect.height }, phonePaddingRef.current ?? pad, 1, chromeInsetsRef.current),
        omega,
      );
    },
    [glideCamera],
  );

  const fitTo = useCallback(
    (board: Board) => {
      const bounds = boardBounds(board);
      if (bounds) snapToBounds(bounds);
    },
    [snapToBounds],
  );

  const autoFitRef = useRef<{ readonly board: Board; readonly camera: Camera } | null>(null);
  const restoreCamera = useCallback(
    (board: Board) => {
      cameraRestoredRef.current = false;
      const saved = loadSavedCamera(boardId);
      if (saved) applyCamera(saved, true);
      else fitTo(board);
      autoFitRef.current = saved ? null : { board, camera: cameraRef.current };
      cameraRestoredRef.current = true;
    },
    [applyCamera, boardId, fitTo],
  );
  // why: WebKit can report a wrong size until its first layout, and a phone rotates. Refit until the camera moves.
  useLayoutEffect(() => {
    const autoFit = autoFitRef.current;
    if (autoFit && autoFit.camera === cameraRef.current) restoreCamera(autoFit.board);
  }, [viewport, restoreCamera]);

  const viewportWorld = useCallback((): Bounds => {
    const rect = rootRectRef.current;
    return normalizeRect(
      screenToWorld(cameraRef.current, { x: 0, y: 0 }),
      screenToWorld(cameraRef.current, { x: rect.width, y: rect.height }),
    );
  }, []);

  const viewCenter = useCallback((): Point => {
    const view = viewportWorld();
    return { x: view.x + view.w / 2, y: view.y + view.h / 2 };
  }, [viewportWorld]);

  const localPoint = useCallback(
    (event: { clientX: number; clientY: number }): Point =>
      pointInRoot(rootRectRef.current, event.clientX, event.clientY),
    [],
  );

  const revealFrame = useCallback(
    (frame: Bounds) => {
      const view = viewportWorld();
      const inView =
        frame.x >= view.x &&
        frame.y >= view.y &&
        frame.x + frame.w <= view.x + view.w &&
        frame.y + frame.h <= view.y + view.h;
      if (inView) return;
      const rect = rootRectRef.current;
      const zoom = cameraRef.current.z;
      glideCamera({
        z: zoom,
        x: rect.width / 2 - (frame.x + frame.w / 2) * zoom,
        y: rect.height / 2 - (frame.y + frame.h / 2) * zoom,
      });
    },
    [glideCamera, viewportWorld],
  );

  const fit = useCallback(() => {
    const bounds = boardBounds(getPresentBoard());
    if (bounds) glideToBounds(bounds);
  }, [getPresentBoard, glideToBounds]);

  return {
    chromeInsetsRef,
    fit,
    glideToBounds,
    snapToBounds,
    restoreCamera,
    revealFrame,
    viewportWorld,
    viewCenter,
    localPoint,
  };
}
