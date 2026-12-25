import { boardJumpIndex, boardOrder, type ProjectGroup } from "../engine/workspace";
import { hasOpenDialog } from "../host";

export const blocksWorkspaceShortcut = (target: EventTarget | null): boolean =>
  hasOpenDialog() || (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)));

export function boardJumpTarget(event: KeyboardEvent, groups: readonly ProjectGroup[]): string | null {
  const index = boardJumpIndex(event);
  return index === null ? null : (boardOrder(groups)[index] ?? null);
}
