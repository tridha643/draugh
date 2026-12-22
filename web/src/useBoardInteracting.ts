import { useCallback, useRef, useState, type RefObject } from "react";

export function useBoardInteracting(worldRef: RefObject<HTMLDivElement | null>) {
  const [interacting, setInteracting] = useState(false);
  const interactRef = useRef({ gesture: false, camera: false });
  const syncInteracting = useCallback(() => {
    const active = interactRef.current.gesture || interactRef.current.camera;
    setInteracting((previous) => (previous === active ? previous : active));
  }, []);

  const onCameraMovingChange = useCallback(
    (moving: boolean) => {
      if (interactRef.current.camera === moving) return;
      interactRef.current.camera = moving;
      const world = worldRef.current;
      if (world) {
        if (moving) world.dataset.moving = "true";
        else delete world.dataset.moving;
      }
      syncInteracting();
    },
    [syncInteracting],
  );

  const onGestureInteractingChange = useCallback(
    (active: boolean) => {
      if (interactRef.current.gesture === active) return;
      interactRef.current.gesture = active;
      syncInteracting();
    },
    [syncInteracting],
  );

  return { interacting, onCameraMovingChange, onGestureInteractingChange };
}
