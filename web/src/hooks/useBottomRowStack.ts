import { useLayoutEffect } from "react";
import { bottomRowStacks, PHONE_ROW_QUERY, phoneRowStacks } from "../engine/chrome";

export function useBottomRowStack(
  appRef: React.RefObject<HTMLDivElement | null>,
  readonly: boolean,
  setStacked: (stacked: boolean) => void,
): void {
  useLayoutEffect(() => {
    const app = appRef.current;
    if (!app) return;
    const parts = [".dock:not(.dock--tucked)", ".view-controls", ".palette-switcher"].map(
      (selector) => app.querySelector<HTMLElement>(selector),
    );
    const measure = (): void => {
      const [dock = 0, left = 0, right = 0] = parts.map((element) => element?.offsetWidth ?? 0);
      const isPhone = typeof matchMedia === "function" && matchMedia(PHONE_ROW_QUERY).matches;
      setStacked(isPhone ? phoneRowStacks(app.clientWidth, dock, left) : bottomRowStacks(app.clientWidth, dock, left, right, parts[1]?.offsetLeft));
    };
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(app);
    for (const element of parts) {
      if (element) resizeObserver.observe(element);
    }
    measure();
    return () => resizeObserver.disconnect();
  }, [appRef, readonly]);
}
