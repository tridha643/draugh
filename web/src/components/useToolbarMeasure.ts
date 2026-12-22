import type { Bounds } from "../../../src/domain/geo";
import { useCallback, useLayoutEffect, useState, type RefObject } from "react";
import { sameBounds } from "./selectionToolbarModel";

const AVOID_SELECTOR = "[data-toolbar-avoid]";

function sameBoundsList(a: readonly Bounds[], b: readonly Bounds[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameBounds(a[i]!, b[i]!)) return false;
  }
  return true;
}

function observeLayout(el: HTMLElement, measure: () => void): () => void {
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
  if (ro) {
    ro.observe(el);
    const nodes = document.querySelectorAll(AVOID_SELECTOR);
    for (let i = 0; i < nodes.length; i++) ro.observe(nodes[i]!);
  }
  const appEl = el.closest(".app");
  const mo = appEl && typeof MutationObserver === "function" ? new MutationObserver(measure) : null;
  if (mo && appEl) mo.observe(appEl, { childList: true });
  return () => {
    ro?.disconnect();
    mo?.disconnect();
  };
}

export function useToolbarMeasure(
  ref: RefObject<HTMLDivElement | null>,
  visible: boolean,
  interacting: boolean,
  layoutKey: string,
  vw: number,
  vh: number,
): { readonly size: { readonly w: number; readonly h: number }; readonly avoid: readonly Bounds[] } {
  const [size, setSize] = useState({ w: 0, h: 40 });
  const [avoid, setAvoid] = useState<readonly Bounds[]>([]);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    const untranslatedContainer = el.parentElement?.offsetParent?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const nodes = document.querySelectorAll(AVOID_SELECTOR);
    const rects: Bounds[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const r = nodes[i]!.getBoundingClientRect();
      rects.push({ x: r.left - untranslatedContainer.left, y: r.top - untranslatedContainer.top, w: r.width, h: r.height });
    }
    setAvoid((prev) => (sameBoundsList(prev, rects) ? prev : rects));
  }, []);

  useLayoutEffect(() => {
    if (!visible || interacting) return;
    measure();
    const el = ref.current;
    if (!el) return;
    return observeLayout(el, measure);
  }, [visible, interacting, layoutKey, vw, vh, measure]);

  return { size, avoid };
}
