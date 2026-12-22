import { useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { screenToWorld } from "../engine/camera";
import { normalizeRect } from "../engine/planeGeometry";
import { HYDRATE_IDLE_BATCH, livePagesInView, livePagesZoomedOut, nextHydrationBatch } from "../hooks/cardHydration";
import { useMissingSnapshots } from "../primitives/missingSnapshots";
import { ZOOM_FAR } from "../hooks/screenScale";
import type { CameraController } from "../hooks/useCameraController";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Card } from "../types";
import { isSafari } from "../engine/device";

export function useCardHydration(cards: readonly Card[], { camera, viewport }: CameraController, { selection, engaged, inspectId }: SelectionController, diveId: string | null, interacting: boolean): ReadonlySet<string> {
  const mounted = useRef<ReadonlySet<string>>(new Set());
  const [batch, nextBatch] = useReducer((n: number) => n + 1, 0);
  const missing = useMissingSnapshots();
  const hydration = useMemo(() => {
    const view = normalizeRect(screenToWorld(camera, { x: 0, y: 0 }), screenToWorld(camera, { x: viewport.w, y: viewport.h }));
    const focused = new Set(selection);
    for (const id of [diveId, engaged, inspectId]) if (id) focused.add(id);
    // why: each live page costs Safari several MB, so a Board with hundreds of Cards keeps only a few and shows snapshots for the rest.
    if (isSafari()) {
      const ids = camera.z < ZOOM_FAR ? livePagesZoomedOut(cards, missing, view, focused) : livePagesInView(cards, mounted.current, view, focused);
      return { ids, more: false };
    }
    const size = mounted.current.size === 0 ? undefined : HYDRATE_IDLE_BATCH;
    return nextHydrationBatch(cards, mounted.current, view, focused, size, true);
  }, [cards, camera, viewport, diveId, engaged, inspectId, selection, batch, missing]);

  useLayoutEffect(() => {
    mounted.current = hydration.ids;
    // why: mounting an iframe can drop a frame, so the rest load in idle time and never while the Board moves.
    if (!hydration.more || interacting) return;
    if (typeof requestIdleCallback !== "function") {
      const timer = setTimeout(nextBatch, 50);
      return () => clearTimeout(timer);
    }
    const handle = requestIdleCallback(nextBatch, { timeout: 300 });
    return () => cancelIdleCallback(handle);
  }, [hydration, interacting]);

  return hydration.ids;
}
