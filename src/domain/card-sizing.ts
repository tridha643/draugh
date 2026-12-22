import type { CardKind, HeightMode } from "./board-values.ts";

/**
 * Per-kind card size envelope. `w` is the default width; `mode` is the height mode a card gets when its writer
 * omits `frame.h`; `auto` cards keep their height inside `[minH, maxH]`.
 */
interface SizePolicy {
  readonly w: number;
  readonly seedH: number;
  readonly minH: number;
  readonly maxH: number;
  readonly mode: HeightMode;
}

export const CARD_SIZE_POLICY = {
  md: { w: 560, seedH: 320, minH: 140, maxH: 880, mode: "auto" },
  diff: { w: 680, seedH: 320, minH: 140, maxH: 760, mode: "auto" },
  html: { w: 640, seedH: 400, minH: 160, maxH: 1400, mode: "auto" },
  "x-post": { w: 440, seedH: 300, minH: 180, maxH: 680, mode: "fixed" },
  image: { w: 560, seedH: 420, minH: 48, maxH: 560, mode: "fixed" },
  trace: { w: 520, seedH: 320, minH: 120, maxH: 720, mode: "auto" },
  shader: { w: 520, seedH: 360, minH: 360, maxH: 360, mode: "fixed" },
  code: { w: 640, seedH: 240, minH: 96, maxH: 900, mode: "auto" },
  terminal: { w: 680, seedH: 240, minH: 96, maxH: 760, mode: "auto" },
  json: { w: 560, seedH: 320, minH: 96, maxH: 880, mode: "auto" },
} as const satisfies Record<CardKind, SizePolicy>;

/** Auto-fit ignores height changes smaller than this, so 1-2px font reflows never ping-pong between tabs. */
export const AUTOFIT_HYSTERESIS_PX = 4;

/** Heights snap up to Draugh's 4px rhythm. */
export const snapHeight = (h: number): number => Math.ceil(h / 4) * 4;

/** A measured content height as an auto card height: snapped to 4px, then held inside the kind's envelope. */
export const clampAutoHeight = (kind: CardKind, h: number): number => {
  const { minH, maxH } = CARD_SIZE_POLICY[kind];
  return Math.min(maxH, Math.max(minH, snapHeight(h)));
};
