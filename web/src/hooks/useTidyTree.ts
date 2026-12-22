import { useCallback, useEffect, useRef } from "react";
import type { UseBoardChromeOptions } from "./boardChromeOptions";

export function useTidyTree(options: UseBoardChromeOptions): React.RefObject<() => void> {
  const { stateRef, worldRef, camera, showToast } = options;

  const tidyAnimRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (tidyAnimRef.current !== null) cancelAnimationFrame(tidyAnimRef.current);
    },
    [],
  );

  const tidyTree = useCallback(() => {
    void import("./tidyTreeMotion").then(({ startTidyTree }) =>
      startTidyTree({ stateRef, worldRef, camera, showToast }, tidyAnimRef),
    );
  }, [camera, showToast, stateRef, worldRef]);
  const tidyTreeRef = useRef(tidyTree);
  tidyTreeRef.current = tidyTree;

  return tidyTreeRef;
}
