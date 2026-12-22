import { useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { screenToWorld } from "../engine/camera";
import { normalizeRect } from "../engine/planeGeometry";
import { nextHydrationBatch } from "../hooks/cardHydration";
import type { CameraController } from "../hooks/useCameraController";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Card } from "../types";

export function useCardHydration(cards: readonly Card[], { camera, viewport }: CameraController, { selection, engaged, inspectId }: SelectionController, diveId: string | null): ReadonlySet<string> {
  const mounted = useRef<ReadonlySet<string>>(new Set());
  const [batch, nextBatch] = useReducer((n: number) => n + 1, 0);
  const hydration = useMemo(() => {
    const view = normalizeRect(screenToWorld(camera, { x: 0, y: 0 }), screenToWorld(camera, { x: viewport.w, y: viewport.h }));
    const focused = new Set(selection);
    for (const id of [diveId, engaged, inspectId]) if (id) focused.add(id);
    return nextHydrationBatch(cards, mounted.current, view, focused);
  }, [cards, camera, viewport, diveId, engaged, inspectId, selection, batch]);

  useLayoutEffect(() => {
    mounted.current = hydration.ids;
    if (!hydration.more) return;
    const handle = requestAnimationFrame(nextBatch);
    return () => cancelAnimationFrame(handle);
  }, [hydration]);

  return hydration.ids;
}
