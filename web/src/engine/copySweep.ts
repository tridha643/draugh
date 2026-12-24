export type CopySurface = Element | null | undefined;

const SWEEP: KeyframeAnimationOptions = { duration: 600, easing: "ease-out" };
const MASK = {
  maskImage: "linear-gradient(100deg, #000 40%, rgb(0 0 0 / 0.2) 50%, #000 60%)",
  maskSize: "300% 100%",
  // why: a Card's toolbar and a note's shadow sit outside their box, and a clipped mask would hide them.
  maskClip: "no-clip",
};

function onScreen(el: Element): boolean {
  const box = el.getBoundingClientRect();
  return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
}

export function playCopySweep(...surfaces: readonly CopySurface[]): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const el of surfaces) {
    if (!el?.animate || !onScreen(el)) continue;
    // why: browsers disagree on gradient masks for SVG groups, so drawings dip in opacity instead.
    if (el instanceof SVGElement) el.animate([{ opacity: 0.2, offset: 0.4 }], SWEEP);
    else el.animate([{ ...MASK, maskPosition: "100% 0" }, { ...MASK, maskPosition: "0% 0" }], SWEEP);
  }
}
