import { useRef } from "react";
import { DOUBLE_TAP_MS } from "./pointerThresholds";

export function useDoubleTap(): (id: string) => boolean {
  const lastTapRef = useRef<{ id: string; t: number } | null>(null);

  const isDoubleTap = (id: string): boolean => {
    const now = performance.now();
    const last = lastTapRef.current;
    const hit = last !== null && last.id === id && now - last.t < DOUBLE_TAP_MS;
    lastTapRef.current = hit ? null : { id, t: now };
    return hit;
  };

  return isDoubleTap;
}
