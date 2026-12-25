import { primitiveFrames } from "../engine/agentCanvas";
import { findDirectionalStop, type ActiveNavStop, type NavDirection } from "../engine/boardNavigation";
import type { NavShortcut } from "../engine/shortcuts";
import { NO_PRIMITIVES } from "./emptyCollections";
import type { SelectionController } from "./useSelectionState";
import type { UseKeyboardShortcutsOptions } from "./keyboardShortcutOptions";

type SelectionSnapshot = SelectionController["selectionRef"]["current"];

function activeStop({ selection, selectedFrame, engaged }: SelectionSnapshot): ActiveNavStop | null {
  const activeCardId = engaged ?? (selection.size === 1 ? ([...selection][0] ?? null) : null);
  if (activeCardId !== null) return { kind: "card", id: activeCardId };
  return selectedFrame !== null ? { kind: "frame", id: selectedFrame } : null;
}

const onlySelectedCard = ({ selection, inkSelection }: SelectionSnapshot): string | undefined =>
  selection.size === 1 && inkSelection.size === 0 ? [...selection][0] : undefined;

const stepToward = (ctx: UseKeyboardShortcutsOptions, nav: NavDirection): boolean => {
  const selection = ctx.selectionState.selectionRef.current;
  if (selection.inkSelection.size > 0) return false;
  const present = ctx.stateRef.current.present();
  const allFrames = [
    ...present.frames,
    ...primitiveFrames(present.primitives ?? NO_PRIMITIVES),
  ];
  const target = findDirectionalStop(present.cards, present.edges, allFrames, activeStop(selection), nav);
  if (!target) return false;
  if (target.kind === "card") ctx.focusCardRef.current(target.id);
  else ctx.focusFrameRef.current(target.id);
  return true;
};

const returnToSelect = (ctx: UseKeyboardShortcutsOptions): void => {
  ctx.chrome.setPopover(null);
  ctx.chrome.setSearchQuery("");
  ctx.setHoverCardId(null);
  ctx.selectionState.clearAllSelections({ includeEngaged: true });
  if (!ctx.readonlyRef.current) ctx.setToolFromKeyboard("select");
};

function navigate(ctx: UseKeyboardShortcutsOptions, nav: NavShortcut): boolean {
  switch (nav) {
    case "escape":
      returnToSelect(ctx);
      break;
    case "palette":
      ctx.preloadCommandPalette();
      ctx.chrome.setOverlay((current) => (current === "palette" ? null : "palette"));
      break;
    case "shortcuts":
      ctx.chrome.setOverlay("shortcuts");
      break;
    case "search":
      ctx.chrome.setPopover("search");
      break;
    case "fit":
      ctx.cameraController.fit();
      break;
    case "fit-selection":
      return ctx.fitSelection();
    case "open": {
      const onlyCardId = onlySelectedCard(ctx.selectionState.selectionRef.current);
      if (onlyCardId === undefined) return false;
      ctx.setDiveId(onlyCardId);
      break;
    }
    default:
      return stepToward(ctx, nav);
  }
  return true;
}

export const runNavShortcut = (
  ctx: UseKeyboardShortcutsOptions,
  nav: NavShortcut,
  event: KeyboardEvent,
): boolean => {
  if (!navigate(ctx, nav)) return false;
  event.preventDefault();
  return true;
};
