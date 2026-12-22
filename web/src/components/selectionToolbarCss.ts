

export const SELECTION_TOOLBAR_CSS = `
.rig-tb-anchor { position: absolute; left: 0; top: 0; pointer-events: none; will-change: transform; transition: opacity 120ms var(--ease-out); }
.rig-tb-anchor[data-interacting] { opacity: 0; transition-duration: 0ms; }
.rig-tb-anchor[data-interacting] .rig-tb { pointer-events: none; }
.rig-tb {
  display: flex; align-items: center; padding: var(--overlay-pad, 4px);
  width: max-content; box-sizing: border-box; flex-wrap: wrap;
  border: 0; border-radius: var(--overlay-radius, 6px);
  background: var(--glass-strong, var(--surface)); color: var(--soft);
  backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter);
  box-shadow: var(--overlay-shadow);
  pointer-events: auto; user-select: none; -webkit-user-select: none;
  transform-origin: bottom center; opacity: 1; transform: scale(1);
  transition: opacity 150ms var(--ease-out), transform 150ms var(--ease-out);
}
.rig-tb[data-placement="below"] { transform-origin: top center; }
@starting-style { .rig-tb { opacity: 0; transform: scale(0.96); } }
/* Balance whole control groups across rows when the toolbar is wider than the viewport. */
.rig-tb__controls { text-align: center; text-wrap: balance; line-height: 0; margin: -1px -4px; }
.rig-tb__group { display: flex; align-items: center; gap: 2px; }
.rig-tb__controls > :is(.rig-tb__group, .note-tones) { display: inline-flex; vertical-align: middle; margin: 1px 4px; }
.rig-tb__slot { position: relative; display: inline-flex; }
.rig-tb__btn {
  position: relative; display: grid; place-items: center; min-width: 28px; height: 28px; padding: 0 4px;
  border: 0; border-radius: var(--overlay-inner-radius, 2px); background: transparent; color: inherit; cursor: pointer;
  transition: transform var(--dur-press, 120ms) var(--ease-out), background-color 120ms ease, color 120ms ease;
}
.rig-tb__controls .rig-tb__btn { min-width: 24px; padding: 0 2px; }
/* Split the gap between hit areas, including when groups wrap onto another row. */
.rig-tb__btn::after { content: ""; position: absolute; inset: -1px; }
.rig-tb__btn:active { transform: scale(var(--press-scale, 0.96)); transition-duration: var(--dur-press, 120ms); }
.rig-tb[data-placement="below"] .dock-tooltip { bottom: auto; top: calc(100% + 8px); transform-origin: top center; }
.rig-tb__btn[aria-pressed="true"] { background: color-mix(in srgb, var(--blue) 18%, transparent); color: var(--ink); }
.rig-tb__btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.rig-tb__btn--danger { color: var(--mark-human); }
.rig-tb__dot {
  width: 14px; height: 14px; border-radius: 50%; background: var(--dot);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink) 14%, transparent);
}
.rig-tb__btn[aria-pressed="true"] .rig-tb__dot { box-shadow: 0 0 0 1.5px var(--surface), 0 0 0 2.5px var(--ink); }
.rig-tb__btn--dot[aria-pressed="true"] { background: transparent; }
.rig-tb__mono { font: 400 11px/1 var(--mono); letter-spacing: 0.02em; font-variant-numeric: tabular-nums; min-width: 34px; text-align: center; }
.rig-tb__icon { display: block; }
.rig-tb__font { font: 400 14px/1 var(--font-excalidraw); min-width: 20px; text-align: center; }
.rig-tb__font[data-font="sans"] { font-family: var(--sans); font-size: 13px; }
.rig-tb__font[data-font="mono"] { font-family: var(--mono); font-size: 12px; }
.rig-tb .note-tones { padding: 0 4px; }
@media (hover: hover) and (pointer: fine) {
  .rig-tb__btn:hover { background: color-mix(in srgb, var(--ink) 7%, transparent); color: var(--ink); }
  .rig-tb__btn--danger:hover { background: color-mix(in srgb, var(--mark-human) 14%, transparent); color: var(--mark-human); }
}
.rig-tb__open { display: inline-flex; align-items: center; gap: 6px; padding: 0 6px; font: 500 13px/1 var(--sans); }
@media (hover: hover) {
  .rig-tb__controls > .rig-tb__group--touch { display: none; }
}
@media (hover: none) {
  .rig-tb__btn, .rig-tb__controls .rig-tb__btn { min-width: 36px; height: 40px; }
}
@media (prefers-reduced-motion: reduce) {
  .rig-tb, .rig-tb__btn { transition-property: opacity, background-color, color; transition-duration: 120ms; transition-timing-function: ease; }
  .rig-tb-anchor { transition-duration: 0ms; }
  .rig-tb, .rig-tb__btn:active { transform: none; }
  @starting-style { .rig-tb { transform: none; } }
}
`;
