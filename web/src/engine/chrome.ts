import type { Board, ConnectionStatus } from "../types";

const HUD_EDGE_PX = 16;
const HUD_GAP_PX = 8;

export function bottomRowStacks(viewportW: number, dockW: number, leftW: number, rightW: number): boolean {
  return (viewportW - dockW) / 2 < HUD_EDGE_PX + Math.max(leftW, rightW) + HUD_GAP_PX;
}

const CSS_STAGE_LEFT_PX = 8;
const CSS_STAGE_LEFT_WITH_SIDEBAR_PX = 261;
const CSS_STAGE_RIGHT_PX = { activity: 298, timeline: 338 } as const;
const POPOVER_MIN_STAGE_PX = 300;

export function stageCramped(viewportW: number, sidebarDocked: boolean, drawer: keyof typeof CSS_STAGE_RIGHT_PX | null): boolean {
  if (drawer === null) return false;
  return viewportW - (sidebarDocked ? CSS_STAGE_LEFT_WITH_SIDEBAR_PX : CSS_STAGE_LEFT_PX) - CSS_STAGE_RIGHT_PX[drawer] < POPOVER_MIN_STAGE_PX;
}

export function isBoardEmpty(board: Board): boolean {
  return board.cards.length === 0 && board.ink.length === 0 && board.frames.length === 0 && board.marks.length === 0 && (board.primitives?.length ?? 0) === 0;
}

export interface ConnectionNotice {
  readonly tone: "retry" | "offline";
  readonly text: string;
}

const edits = (n: number): string => (n === 1 ? "1 edit" : `${n} edits`);

export function connectionNotice(status: ConnectionStatus, pending: number): ConnectionNotice | null {
  if (status === "denied") return { tone: "offline", text: "No access · sample board, edits are not saved" };
  if (status === "offline") return { tone: "offline", text: "Offline · sample board, edits are not saved" };
  if (status === "reconnecting") return { tone: "retry", text: pending > 0 ? `Reconnecting · ${edits(pending)} waiting` : "Reconnecting…" };
  if (pending > 0) return { tone: "retry", text: `Saving ${edits(pending)}…` };
  return null;
}

export function originTowardTrigger(popoverWidth: number, popoverCenter: number, triggerCenter: number): number {
  return Math.min(popoverWidth, Math.max(0, popoverWidth / 2 + triggerCenter - popoverCenter));
}
