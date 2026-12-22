import type { Board, ConnectionStatus } from "../types";

/** Distance the bottom controls keep from the viewport edge, and from each other, in CSS px. */
const HUD_EDGE_PX = 16;
const HUD_GAP_PX = 8;

/**
 * True when the centered dock would touch the view controls or the palette switcher on its row. The two side
 * controls then move up one row (`data-stacked` in styles.css), whatever the viewport width or pin count.
 */
export function bottomRowStacks(viewportW: number, dockW: number, leftW: number, rightW: number): boolean {
  return (viewportW - dockW) / 2 < HUD_EDGE_PX + Math.max(leftW, rightW) + HUD_GAP_PX;
}

/** Canvas width the sidebar, and each right drawer, takes from the stage; the same numbers as `--stage-left` / `--stage-right` in styles.css. */
const STAGE_EDGE_PX = 8;
const SIDEBAR_STAGE_PX = 261;
const DRAWER_STAGE_PX = { activity: 298, timeline: 338 } as const;
/** Below this the popovers above the dock cannot sit beside a drawer, so the two take turns. */
const POPOVER_MIN_STAGE_PX = 300;

/**
 * True when the stage left between the sidebar and an open drawer is too narrow for a popover above the dock.
 * `sidebarDocked` is the sidebar as a side panel (not the phone drawer over a scrim).
 */
export function stageCramped(viewportW: number, sidebarDocked: boolean, drawer: keyof typeof DRAWER_STAGE_PX | null): boolean {
  if (drawer === null) return false;
  return viewportW - (sidebarDocked ? SIDEBAR_STAGE_PX : STAGE_EDGE_PX) - DRAWER_STAGE_PX[drawer] < POPOVER_MIN_STAGE_PX;
}

/** Nothing on the board at all: no cards, ink, frames, marks, or agent drawings. */
export function isBoardEmpty(board: Board): boolean {
  return board.cards.length === 0 && board.ink.length === 0 && board.frames.length === 0 && board.marks.length === 0 && (board.primitives?.length ?? 0) === 0;
}

export interface ConnectionNotice {
  readonly tone: "retry" | "offline";
  readonly text: string;
}

const edits = (n: number): string => (n === 1 ? "1 edit" : `${n} edits`);

/** What the connection pill says, or null while the board is in sync. `pending` counts writes waiting to be sent. */
export function connectionNotice(status: ConnectionStatus, pending: number): ConnectionNotice | null {
  if (status === "denied") return { tone: "offline", text: "No access · sample board, edits are not saved" };
  if (status === "offline") return { tone: "offline", text: "Offline · sample board, edits are not saved" };
  if (status === "reconnecting") return { tone: "retry", text: pending > 0 ? `Reconnecting · ${edits(pending)} waiting` : "Reconnecting…" };
  if (pending > 0) return { tone: "retry", text: `Saving ${edits(pending)}…` };
  return null;
}

/**
 * `transform-origin` x (px from the popover's left edge) that points at its trigger, so the popover scales out of
 * the control that opened it. Clamped inside the popover; `popoverCenter` and `triggerCenter` share one axis.
 */
export function originTowardTrigger(popoverWidth: number, popoverCenter: number, triggerCenter: number): number {
  return Math.min(popoverWidth, Math.max(0, popoverWidth / 2 + triggerCenter - popoverCenter));
}
