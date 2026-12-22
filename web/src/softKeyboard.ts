const MIN_KEYBOARD_PX = 100;

// why: iOS draws the keyboard over the page without resizing it, so fields at the bottom need its height to stay in view.
export function trackSoftKeyboard(): void {
  const visible = window.visualViewport;
  if (!visible) return;
  let shown = false;
  const update = (): void => {
    const covered = Math.round(window.innerHeight - visible.height * visible.scale - (visible.scale > 1.01 ? 0 : visible.offsetTop));
    const height = covered >= MIN_KEYBOARD_PX ? covered : 0;
    document.documentElement.style.setProperty("--keyboard", `${height}px`);
    // why: iOS can leave the page scrolled after the keyboard closes, which puts the toolbars out of reach.
    if (shown && height === 0) window.scrollTo(0, 0);
    shown = height > 0;
  };
  visible.addEventListener("resize", update);
  visible.addEventListener("scroll", update);
}
