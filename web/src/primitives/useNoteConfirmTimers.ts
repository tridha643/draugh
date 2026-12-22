import { useEffect, useRef } from "react";

const CONFIRM_MS = 1400;

export function useNoteConfirmTimers() {
  const confirmTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = confirmTimersRef.current;
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, []);
  const afterConfirm = (after: () => void): void => {
    const timer = setTimeout(() => {
      confirmTimersRef.current.delete(timer);
      after();
    }, CONFIRM_MS);
    confirmTimersRef.current.add(timer);
  };
  return afterConfirm;
}
