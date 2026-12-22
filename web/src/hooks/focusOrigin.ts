const PRESSABLE = 'button, a[href], summary, [role="button"]';

export interface FocusOrigin {
  /** True when Space and Enter should press the button or link `event` was typed on. */
  readonly presses: (event: KeyboardEvent) => boolean;
  readonly stop: () => void;
}

/** The element an event started on, even inside an embed's shadow root. */
const origin = (event: Event): Element | null => {
  const start = event.composedPath()[0];
  return start instanceof Element ? start : null;
};

/**
 * Remembers which focused button belongs to the mouse. A clicked tool keeps focus, and Space must still pan the
 * canvas then. `:focus-visible` can't tell: Chrome turns it on for a clicked button at the next key.
 */
export function trackFocusOrigin(): FocusOrigin {
  let clicked: Element | null = null;
  const onMouseDown = (event: MouseEvent): void => {
    const target = origin(event);
    const root = target?.getRootNode();
    // A press on the canvas leaves focus where it was, so that button now yields to the canvas too.
    const focused = root instanceof Document || root instanceof ShadowRoot ? root.activeElement : null;
    clicked = target?.closest(PRESSABLE) ?? focused;
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Tab") clicked = null;
  };
  window.addEventListener("mousedown", onMouseDown, true);
  window.addEventListener("keydown", onKeyDown, true);
  return {
    presses: (event) => {
      const button = origin(event)?.closest(PRESSABLE) ?? null;
      // Picking the armed tool again does nothing, so its Space pans.
      return button !== null && button !== clicked && !button.matches("[data-dock-tool] [data-active]");
    },
    stop: () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    },
  };
}
