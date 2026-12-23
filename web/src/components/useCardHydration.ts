import { useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { screenToWorld } from "../engine/camera";
import { normalizeRect } from "../engine/planeGeometry";
import { whenIdle } from "../engine/whenIdle";
import { HYDRATE_IDLE_BATCH, livePagesInView, livePagesZoomedOut, nextHydrationBatch } from "../hooks/cardHydration";
import { ZOOM_FAR } from "../hooks/screenScale";
import { useMissingSnapshots } from "../primitives/missingSnapshots";
import type { CameraController } from "../hooks/useCameraController";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Card } from "../types";
import { isSafari } from "../engine/device";

export function useCardHydration(cards: readonly Card[], pictures: boolean, { camera, viewport }: CameraController, { selection, engaged, inspectId }: SelectionController, diveId: string | null, interacting: boolean): ReadonlySet<string> {
  const mounted = useRef<ReadonlySet<string>>(new Set());
  const [batch, nextBatch] = useReducer((n: number) => n + 1, 0);
  const missing = useMissingSnapshots();
  const hydration = useMemo(() => {
    const view = normalizeRect(screenToWorld(camera, { x: 0, y: 0 }), screenToWorld(camera, { x: viewport.w, y: viewport.h }));
    const focused = new Set(selection);
    for (const id of [diveId, engaged, inspectId]) if (id) focused.add(id);
    const live = mounted.current;
    const zoomedOut = camera.z < ZOOM_FAR;
    // why: each live page costs Safari several MB, so a Board with hundreds of Cards keeps only a few and shows snapshots for the rest.
    if (isSafari()) {
      const ids = zoomedOut ? livePagesZoomedOut(cards, missing, view, focused) : livePagesInView(cards, live, view, focused);
      return { ids, more: false };
    }
    const size = live.size > 0 ? HYDRATE_IDLE_BATCH : undefined;
    const far = pictures && zoomedOut;
    const pages = far ? cards.filter((card) => missing.has(card.id) || focused.has(card.id)) : cards;
    return nextHydrationBatch(pages, live, view, focused, size, !far);
  }, [cards, pictures, camera, viewport, diveId, engaged, inspectId, selection, batch, missing]);

  useLayoutEffect(() => {
    mounted.current = hydration.ids;
    // why: mounting an iframe can drop a frame, so the rest load in idle time and never while the Board moves.
    if (!hydration.more || interacting) return;
    return whenIdle(nextBatch, 300, 50);
  }, [hydration, interacting]);

  return hydration.ids;
}
