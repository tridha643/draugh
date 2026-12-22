import { useEffect, useRef, useState } from "react";
import { liveDiveId } from "./engine/diveInk";
import type { Card } from "./types";

export function useDiveTarget(cards: readonly Card[], showToast: (text: string) => void) {
  const [diveTarget, setDiveId] = useState<string | null>(null);
  const diveId = liveDiveId(diveTarget, cards);
  useEffect(() => {
    if (diveTarget === null || diveId !== null) return;
    setDiveId(null);
    showToast("That card was deleted — Deep Dive closed");
  }, [diveTarget, diveId, showToast]);
  const diveIdRef = useRef(diveId);
  diveIdRef.current = diveId;

  return { diveId, diveIdRef, setDiveId };
}
