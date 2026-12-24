import type { Board, ConnectionStatus } from "../types";

const HUD_EDGE_PX = 16;
const HUD_GAP_PX = 8;

export function bottomRowStacks(viewportW: number, dockW: number, leftW: number, rightW: number, edgePx = HUD_EDGE_PX): boolean {
  return (viewportW - dockW) / 2 < edgePx + Math.max(leftW, rightW) + HUD_GAP_PX;
}

export const PHONE_ROW_QUERY = "(hover: none) and (max-width: 640px)";
export const PHONE_TOOLS_QUERY = `${PHONE_ROW_QUERY}, (hover: none) and (max-height: 500px)`;
const PHONE_EDGE_PX = 10;

export function phoneRowStacks(viewportW: number, dockW: number, viewControlsW: number): boolean {
  return viewportW < 2 * PHONE_EDGE_PX + HUD_GAP_PX + dockW + viewControlsW;
}

const CSS_STAGE_LEFT_PX = 8;
const CSS_STAGE_RIGHT_PX = { activity: 298, timeline: 338 } as const;
const POPOVER_MIN_STAGE_PX = 300;

export function stageCramped(viewportW: number, drawer: keyof typeof CSS_STAGE_RIGHT_PX | null): boolean {
  if (drawer === null) return false;
  return viewportW - CSS_STAGE_LEFT_PX - CSS_STAGE_RIGHT_PX[drawer] < POPOVER_MIN_STAGE_PX;
}

export function isBoardEmpty(board: Board): boolean {
  return board.cards.length === 0 && board.ink.length === 0 && board.frames.length === 0 && board.marks.length === 0 && (board.primitives?.length ?? 0) === 0;
}

export interface ConnectionNotice {
  readonly tone: "retry" | "offline";
  readonly text: string;
}

export const NO_ACCESS_TEXT = "No access — sign in with an account this server allows";

// why: a denied visitor reached the server but lacks access, so "Offline" points them the wrong way.
export const notSentText = (status: ConnectionStatus, offline: string): string => (status === "denied" ? NO_ACCESS_TEXT : offline);

const edits = (n: number): string => (n === 1 ? "1 edit" : `${n} edits`);

export function connectionNotice(status: ConnectionStatus, pending: number): ConnectionNotice | null {
  if (status === "denied") return { tone: "offline", text: "No access · sign in with an allowed account" };
  if (status === "offline") return { tone: "offline", text: "Offline · sample board, edits are not saved" };
  if (status === "reconnecting") return { tone: "retry", text: pending > 0 ? `Reconnecting · ${edits(pending)} waiting` : "Reconnecting…" };
  if (pending > 0) return { tone: "retry", text: `Saving ${edits(pending)}…` };
  return null;
}

export function originTowardTrigger(popoverWidth: number, popoverCenter: number, triggerCenter: number): number {
  return Math.min(popoverWidth, Math.max(0, popoverWidth / 2 + triggerCenter - popoverCenter));
}
