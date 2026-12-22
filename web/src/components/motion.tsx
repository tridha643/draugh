import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement, type RefObject } from "react";
import { originTowardTrigger } from "../engine/chrome";
import { runSpring, SPRINGS, trackVelocity, type PointerSample } from "../engine/spring";

export function useOriginToward(ref: RefObject<HTMLElement | null>, trigger: string, centered: boolean, placement?: number): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const app = el?.closest(".app");
    const target = app?.querySelector(trigger);
    if (!el || !app || !target) return;
    const base = (el.offsetParent ?? app).getBoundingClientRect().left;
    const unscaledWidth = el.offsetWidth;
    const unscaledCenter = base + el.offsetLeft + (centered ? 0 : unscaledWidth / 2);
    const to = target.getBoundingClientRect();
    el.style.setProperty("--origin-x", `${originTowardTrigger(unscaledWidth, unscaledCenter, to.left + to.width / 2)}px`);
  }, [ref, trigger, centered, placement]);
}

export const EXIT_MS = 160;

export const isTouchScreen = (): boolean => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;

export const isSafari = (): boolean => typeof window !== "undefined" && "GestureEvent" in window;

export const prefersReducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function usePresence(show: boolean): boolean {
  const [mounted, setMounted] = useState(show);
  if (show && !mounted) setMounted(true);
  useEffect(() => {
    if (show || !mounted) return;
    const timer = setTimeout(() => setMounted(false), prefersReducedMotion() ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [show, mounted]);
  return show || mounted;
}

export function Presence({ show, children }: { readonly show: boolean; readonly children: (leaving: boolean) => ReactElement }): ReactElement | null {
  return usePresence(show) ? children(!show) : null;
}

export function useDeferredClose(): readonly [leaving: boolean, close: (done: () => void) => void] {
  const [leaving, setLeaving] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );
  const close = useCallback((done: () => void) => {
    if (timerRef.current !== null) return;
    if (prefersReducedMotion()) return done();
    setLeaving(true);
    timerRef.current = setTimeout(done, EXIT_MS);
  }, []);
  return [leaving, close];
}

const SWIPE_SLOP_PX = 8;
const FLICK_PX_PER_S = 500;
const DISMISS_FRACTION = 0.35;
const NARROW = "(max-width: 768px)";

interface Swipe {
  readonly id: number;
  x0: number;
  readonly y0: number;
  active: boolean;
  dx: number;
  samples: readonly PointerSample[];
}

const translate = (el: HTMLElement, x: number): void => {
  el.style.transform = `translate3d(${x}px, 0, 0)`;
};

function swipeIntent(outwardDx: number, dy: number): "undecided" | "scroll" | "swipe" {
  if (Math.max(Math.abs(outwardDx), Math.abs(dy)) < SWIPE_SLOP_PX) return "undecided";
  return outwardDx > Math.abs(dy) ? "swipe" : "scroll";
}

export function useSwipeDismiss(ref: RefObject<HTMLElement | null>, onDismiss: () => void, side: "left" | "right" = "left") {
  const outward = side === "left" ? -1 : 1;
  const canSwipe = (): boolean => (side === "right" ? isTouchScreen() : matchMedia(NARROW).matches);
  const swipeRef = useRef<Swipe | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const settlingRef = useRef(0);
  useEffect(() => () => cancelRef.current?.(), []);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>): void => {
    // why: a second finger must not take over a swipe, or the drawer stays wherever the first finger left it.
    if (e.pointerType !== "touch" || swipeRef.current?.active || !canSwipe()) return;
    swipeRef.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, active: false, dx: 0, samples: [{ t: e.timeStamp, x: e.clientX }] };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>): void => {
    const swipe = swipeRef.current;
    const el = ref.current;
    if (!swipe || swipe.id !== e.pointerId || !el) return;
    if (!swipe.active) {
      const intent = swipeIntent((e.clientX - swipe.x0) * outward, e.clientY - swipe.y0);
      if (intent === "scroll") swipeRef.current = null;
      if (intent !== "swipe") return;
      swipe.active = true;
      // why: a drawer grabbed while it springs back keeps moving from where it is.
      cancelRef.current?.();
      swipe.x0 -= settlingRef.current;
      settlingRef.current = 0;
    }
    if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
    el.dataset.swiping = "";
    swipe.dx = outward * Math.max(0, (e.clientX - swipe.x0) * outward);
    swipe.samples = trackVelocity(swipe.samples, { t: e.timeStamp, x: e.clientX }).samples;
    translate(el, swipe.dx);
  };

  const release = (e: ReactPointerEvent<HTMLElement>, canDismiss: boolean): void => {
    const swipe = swipeRef.current;
    const el = ref.current;
    if (swipe?.id !== e.pointerId) return;
    swipeRef.current = null;
    if (!swipe.active || !el) return;
    const velocity = canDismiss ? trackVelocity(swipe.samples, { t: e.timeStamp, x: e.clientX }).velocity : 0;
    if (canDismiss && (swipe.dx * outward > el.offsetWidth * DISMISS_FRACTION || velocity * outward > FLICK_PX_PER_S)) {
      delete el.dataset.swiping;
      el.style.transform = "";
      onDismiss();
      return;
    }
    if (prefersReducedMotion()) {
      el.style.transform = "";
      delete el.dataset.swiping;
      return;
    }
    settlingRef.current = swipe.dx;
    cancelRef.current = runSpring({ position: swipe.dx, velocity }, 0, SPRINGS.settle, (s) => {
      translate(el, s.position);
      settlingRef.current = s.position;
      if (s.position !== 0 || s.velocity !== 0) return;
      el.style.transform = "";
      delete el.dataset.swiping;
    });
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => release(e, true),
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => release(e, false),
  };
}

const STAGGER_CAP = 8;

export const staggerStyle = (i: number): CSSProperties => ({ "--i": Math.min(i, STAGGER_CAP) }) as CSSProperties;
