import { useCallback, useRef, useState } from "react";
import { loadArrowPrefs, saveArrowPrefs, type ArrowPrefs } from "./engine/arrowPrefs";

export function useArrowPrefs() {
  const [initialArrowPrefs] = useState(loadArrowPrefs);
  const arrowPrefsRef = useRef<ArrowPrefs>(initialArrowPrefs);
  const rememberArrow = useCallback((patch: ArrowPrefs) => {
    arrowPrefsRef.current = { ...arrowPrefsRef.current, ...patch };
    saveArrowPrefs(arrowPrefsRef.current);
  }, []);

  return { arrowPrefsRef, rememberArrow };
}
