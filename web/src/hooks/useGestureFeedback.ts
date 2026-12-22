import { useCallback, useEffect, useRef, useState } from "react";
import type { RigHandle } from "../engine/rigHandles";
import type { SnapHit } from "../engine/snap";
import { targetKey } from "../engine/snapTargets";
import { NO_HITS } from "./emptyCollections";

export interface GestureFeedback {
  readonly hoverTimerRef: React.RefObject<ReturnType<typeof setTimeout> | null>;
  readonly hoverPendingRef: React.RefObject<string | null>;
  readonly rigActive: RigHandle | null;
  readonly setRigActive: (handle: RigHandle | null) => void;
  readonly snapHits: readonly SnapHit[];
  readonly showSnap: (hits: readonly SnapHit[]) => void;
}

function snapHitsKey(hits: readonly SnapHit[]): string {
  return hits.map((hit) => `${targetKey(hit.target.kind, hit.target.id)}:${hit.anchor}`).join("|");
}

export function useGestureFeedback(): GestureFeedback {
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverPendingRef = useRef<string | null>(null);
  const [rigActive, setRigActive] = useState<RigHandle | null>(null);
  const [snapHits, setSnapHits] = useState<readonly SnapHit[]>(NO_HITS);
  const snapKeyRef = useRef("");

  useEffect(
    () => () => {
      if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    },
    [],
  );

  const showSnap = useCallback((hits: readonly SnapHit[]) => {
    const key = snapHitsKey(hits);
    if (key === snapKeyRef.current) return;
    snapKeyRef.current = key;
    setSnapHits(hits.length === 0 ? NO_HITS : hits);
  }, []);

  return { hoverTimerRef, hoverPendingRef, rigActive, setRigActive, snapHits, showSnap };
}
