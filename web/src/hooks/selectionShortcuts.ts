import type { ReorderDirection } from "../engine/reorderInkShapes";
import { NUDGE_STEP, NUDGE_STEP_SHIFT } from "../engine/translateSelection";
import type { Point } from "../../../src/domain/geo";
import type { UseKeyboardShortcutsOptions } from "./keyboardShortcutOptions";

const ARROW_KEYS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

const META_ACTIONS: ReadonlyMap<string, (ctx: UseKeyboardShortcutsOptions) => void> = new Map([
  ["a", (ctx) => ctx.selectionState.selectAll()],
  ["shift+h", (ctx) => ctx.setDrawer((current) => (current === "activity" ? null : "activity"))],
  ["d", (ctx) => ctx.selectionState.duplicateSelection()],
]);

const runStructureShortcut = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent, lower: string): void => {
  const { inkSelection, selectedFrame } = ctx.selectionState.selectionRef.current;
  const lock = lower === "l";
  if (ctx.gestureRef.current || (!inkSelection.size && !(lock && selectedFrame))) return;
  event.preventDefault();
  ctx.selectionState.onStructure(lock ? "lock" : event.shiftKey ? "ungroup" : "group");
};

export const handleMetaShortcut = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): void => {
  if (event.altKey) return;
  const lower = event.key.toLowerCase();
  if (lower === "g" || (lower === "l" && event.shiftKey)) {
    runStructureShortcut(ctx, event, lower);
    return;
  }
  if (lower === "enter") {
    event.preventDefault();
    // why: sending closes the note, so a held ⌘Enter keeps repeating here and would send again.
    if (!event.repeat) void ctx.sendReview();
    return;
  }
  const action = META_ACTIONS.get(event.shiftKey ? `shift+${lower}` : lower);
  if (!action) return;
  event.preventDefault();
  action(ctx);
};

export const runDelete = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): boolean => {
  if (event.key !== "Backspace" && event.key !== "Delete") return false;
  if (!ctx.selectionState.deleteSelection()) return false;
  event.preventDefault();
  return true;
};

export const runNudge = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): boolean => {
  const { selection: cardIds, inkSelection: inkIds } = ctx.selectionState.selectionRef.current;
  const step = event.shiftKey ? NUDGE_STEP_SHIFT : NUDGE_STEP;
  const arrow = ARROW_KEYS[event.key];
  const canNudge =
    arrow &&
    !event.altKey &&
    ctx.gestureRef.current === null &&
    (inkIds.size > 0 || (event.shiftKey && cardIds.size > 0));
  if (!canNudge) return false;
  event.preventDefault();
  ctx.selectionState.nudge(arrow.x * step, arrow.y * step);
  return true;
};

export const runReorder = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): boolean => {
  const { inkSelection: inkIds } = ctx.selectionState.selectionRef.current;
  if ((event.key !== "[" && event.key !== "]") || inkIds.size === 0) return false;
  event.preventDefault();
  const direction: ReorderDirection = event.key === "]" ? "forward" : "backward";
  ctx.selectionState.onReorder(direction);
  return true;
};
