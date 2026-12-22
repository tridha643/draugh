import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement, type RefObject } from "react";
import { originTowardTrigger } from "../engine/chrome";
import { runSpring, SPRINGS, trackVelocity, type PointerSample } from "../engine/spring";

/**
 * Points a popover's `transform-origin` (`--origin-x`) at the control that opened it, so it scales out of its
 * trigger. `trigger` is a selector within the board; `centered` says the popover is placed by its center
 * (`left` plus a -50% shift) rather than by its edge. A change of `placement` means the popover moved.
 */
export function useOriginToward(ref: RefObject<HTMLElement | null>, trigger: string, centered: boolean, placement?: number): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const app = el?.closest(".app");
    const target = app?.querySelector(trigger);
    if (!el || !app || !target) return;
    // Layout offsets, not the live rect: the popover is mid-scale on its first frame.
    const base = (el.offsetParent ?? app).getBoundingClientRect().left;
    const width = el.offsetWidth;
    const center = base + el.offsetLeft + (centered ? 0 : width / 2);
    const to = target.getBoundingClientRect();
    el.style.setProperty("--origin-x", `${originTowardTrigger(width, center, to.left + to.width / 2)}px`);
  }, [ref, trigger, centered, placement]);
}

/** Exit choreography length; matches `--dur-exit` in styles.css. */
export const EXIT_MS = 160;

export const prefersReducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** True while `show`, and for `EXIT_MS` after it turns off so the panel can play its exit (at once under reduced motion). */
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

/** Mounts `children` while `show`, keeping them through their exit with `leaving` set; reopening mid-exit reverses it. */
export function Presence({ show, children }: { readonly show: boolean; readonly children: (leaving: boolean) => ReactElement }): ReactElement | null {
  return usePresence(show) ? children(!show) : null;
}

/** For a panel that owns its close: `close(done)` plays the exit, then runs `done` once; repeat calls while leaving are ignored. */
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
/** A leftward release faster than this dismisses however short the drag was. */
const FLICK_PX_PER_S = 500;
/** Dragged past this share of its width, the drawer dismisses on release. */
const DISMISS_FRACTION = 0.35;
const NARROW = "(max-width: 768px)";

interface Swipe {
  readonly id: number;
  readonly x0: number;
  readonly y0: number;
  active: boolean;
  dx: number;
  samples: readonly PointerSample[];
}

const translate = (el: HTMLElement, x: number): void => {
  el.style.transform = `translate3d(${x}px, 0, 0)`;
};

/**
 * Touch swipe-to-dismiss for the narrow-screen sidebar drawer: it follows the finger leftward with transitions off
 * (`data-swiping`), dismisses on a long drag or a quick flick, and otherwise springs home carrying the release velocity.
 * Vertical drags stay native scrolls.
 */
export function useSwipeDismiss(ref: RefObject<HTMLElement | null>, onDismiss: () => void) {
  const swipeRef = useRef<Swipe | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>): void => {
    if (e.pointerType !== "touch" || !matchMedia(NARROW).matches) return;
    cancelRef.current?.();
    swipeRef.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, active: false, dx: 0, samples: [{ t: e.timeStamp, x: e.clientX }] };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>): void => {
    const swipe = swipeRef.current;
    const el = ref.current;
    if (!swipe || swipe.id !== e.pointerId || !el) return;
    const rawDx = e.clientX - swipe.x0;
    if (!swipe.active) {
      const dy = e.clientY - swipe.y0;
      if (Math.max(Math.abs(rawDx), Math.abs(dy)) < SWIPE_SLOP_PX) return;
      // Rightward or mostly vertical: not a dismiss; leave it to the native scroll.
      if (rawDx > 0 || Math.abs(rawDx) <= Math.abs(dy)) {
        swipeRef.current = null;
        return;
      }
      swipe.active = true;
    }
    if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
    el.dataset.swiping = "";
    swipe.dx = Math.min(0, rawDx);
    swipe.samples = trackVelocity(swipe.samples, { t: e.timeStamp, x: e.clientX }).samples;
    translate(el, swipe.dx);
  };

  /** Releases the drag: dismiss past the distance or flick threshold, otherwise spring home carrying `velocity`. */
  const release = (e: ReactPointerEvent<HTMLElement>, canDismiss: boolean): void => {
    const swipe = swipeRef.current;
    const el = ref.current;
    swipeRef.current = null;
    if (!swipe?.active || swipe.id !== e.pointerId || !el) return;
    const velocity = canDismiss ? trackVelocity(swipe.samples, { t: e.timeStamp, x: e.clientX }).velocity : 0;
    if (canDismiss && (swipe.dx < -el.offsetWidth * DISMISS_FRACTION || velocity < -FLICK_PX_PER_S)) {
      // Hand the drag offset to the exit transition: it runs from here to off-screen.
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
    cancelRef.current = runSpring({ position: swipe.dx, velocity }, 0, SPRINGS.settle, (s) => {
      translate(el, s.position);
      if (s.position !== 0 || s.velocity !== 0) return;
      el.style.transform = "";
      delete el.dataset.swiping;
    });
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => release(e, true),
    // A cancelled pointer carries no trustworthy position, so it only ever springs home.
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => release(e, false),
  };
}

/** Entrance stagger step for list rows; rows past the cap all arrive together so long lists never drag. */
const STAGGER_CAP = 8;

/** Inline `--i` for a list row's staggered entrance (`animation-delay: calc(var(--i) * var(--stagger))`). */
export const staggerStyle = (i: number): CSSProperties => ({ "--i": Math.min(i, STAGGER_CAP) }) as CSSProperties;
