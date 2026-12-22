const PRESSABLE = 'button, a[href], summary, [role="button"]';

export interface FocusOrigin {
  readonly presses: (event: KeyboardEvent) => boolean;
  readonly stop: () => void;
}

const origin = (event: Event): Element | null => {
  const start = event.composedPath()[0];
  return start instanceof Element ? start : null;
};

// why: `:focus-visible` can't replace this, because Chrome turns it on for a clicked button at the next key.
export function trackFocusOrigin(): FocusOrigin {
  let clicked: Element | null = null;
  const onMouseDown = (event: MouseEvent): void => {
    const target = origin(event);
    const root = target?.getRootNode();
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
      return button !== null && button !== clicked && !button.matches("[data-dock-tool] [data-active]");
    },
    stop: () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    },
  };
}
