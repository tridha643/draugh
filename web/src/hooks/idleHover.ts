import type { PointerEvent as ReactPointerEvent } from "react";
import { findSnapIndexed, SNAP_RADIUS_PX } from "../engine/snap";
import { NO_HITS } from "./emptyCollections";
import { HOVER_INTENT_MS } from "./pointerThresholds";
import { pointerWorld, type GestureRuntime } from "./gestureRuntime";

function showIdleSnap(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): void {
  const { hoverTargetIndex, showSnap, cameraRef } = run;
  const world = pointerWorld(run, event);
  const hit = hoverTargetIndex
    ? findSnapIndexed(world, hoverTargetIndex, SNAP_RADIUS_PX / cameraRef.current.z)
    : null;
  showSnap(hit ? [hit] : NO_HITS);
}

function trackHoverCard(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): void {
  const { hoverPendingRef, hoverTimerRef, setHoverCardId } = run;
  const hitCardId =
    event.target instanceof Element
      ? (event.target.closest<HTMLElement>(".card[data-card-id]")?.dataset.cardId ?? null)
      : null;
  if (hitCardId === hoverPendingRef.current) return;
  hoverPendingRef.current = hitCardId;
  if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
  if (hitCardId === null) {
    hoverTimerRef.current = null;
    setHoverCardId(null);
  } else {
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setHoverCardId(hitCardId);
    }, HOVER_INTENT_MS);
  }
}

export function updateIdleHover(run: GestureRuntime, event: ReactPointerEvent<HTMLDivElement>): void {
  const { tool, spaceHeld, diveId, searchOpen } = run;
  if ((tool === "arrow" || tool === "line") && !spaceHeld) showIdleSnap(run, event);
  if ((tool === "select" || tool === "hand") && !diveId && !searchOpen) trackHoverCard(run, event);
}
