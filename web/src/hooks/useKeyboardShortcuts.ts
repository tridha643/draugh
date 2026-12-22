import { useEffect, useRef } from "react";
import { TOOL_KEYS } from "../components/CollapsibleDock";
import { primitiveFrames } from "../engine/agentCanvas";
import { resetZoom, zoomStep } from "../engine/camera";
import { findDirectionalStop, type ActiveNavStop, type NavDirection } from "../engine/boardNavigation";
import { historyShortcut, zoomShortcut, navShortcut, type NavShortcut } from "../engine/shortcuts";
import type { ReorderDirection } from "../engine/reorderInkShapes";
import { NUDGE_STEP, NUDGE_STEP_SHIFT } from "../engine/translateSelection";
import type { Tool } from "../types";
import type { useBoardState } from "../useBoardState";
import type { Drawer } from "./boardPanels";
import { ARROW_KEYS } from "./canvasHelpers";
import { isEditableTarget } from "./editableTarget";
import { NO_PRIMITIVES } from "./emptyCollections";
import type { Gesture } from "./gestureTypes";
import { trackFocusOrigin, type FocusOrigin } from "./focusOrigin";
import type { BoardChromeController } from "./useBoardChrome";
import type { CameraController } from "./useCameraController";
import type { SelectionController } from "./useSelectionState";

type BoardStateHandle = ReturnType<typeof useBoardState>;

export interface UseKeyboardShortcutsOptions {
  readonly diveId: string | null;
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly readonlyRef: React.RefObject<boolean>;
  readonly toolLockedRef: React.RefObject<boolean>;
  readonly gestureRef: React.RefObject<Gesture | null>;
  readonly abortGestureRef: React.RefObject<() => boolean>;
  readonly focusCardRef: React.RefObject<(cardId: string) => void>;
  readonly focusFrameRef: React.RefObject<(frameId: string) => void>;
  readonly chrome: BoardChromeController;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly setSpaceHeld: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setInstantUi: (instant: boolean) => void;
  readonly setToolFromKeyboard: (tool: Tool) => void;
  readonly setLock: (locked: boolean) => void;
  readonly setDiveId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setHoverCardId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setDrawer: React.Dispatch<React.SetStateAction<Drawer | null>>;
  readonly openImagePicker: () => void;
  readonly preloadCommandPalette: () => void;
}

type SelectionSnapshot = SelectionController["selectionRef"]["current"];

function activeStop({ selection, selectedFrame, engaged }: SelectionSnapshot): ActiveNavStop | null {
  const activeCardId = engaged ?? (selection.size === 1 ? ([...selection][0] ?? null) : null);
  if (activeCardId !== null) return { kind: "card", id: activeCardId };
  return selectedFrame !== null ? { kind: "frame", id: selectedFrame } : null;
}

const onlySelectedCard = ({ selection, inkSelection }: SelectionSnapshot): string | undefined =>
  selection.size === 1 && inkSelection.size === 0 ? [...selection][0] : undefined;

const META_ACTIONS: ReadonlyMap<string, (ctx: UseKeyboardShortcutsOptions) => void> = new Map([
  ["a", (ctx) => ctx.selectionState.selectAll()],
  ["shift+h", (ctx) => ctx.setDrawer((current) => (current === "activity" ? null : "activity"))],
  ["d", (ctx) => ctx.selectionState.duplicateSelection()],
]);

export function useKeyboardShortcuts(options: UseKeyboardShortcutsOptions): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const focusOriginRef = useRef<FocusOrigin | null>(null);
  useEffect(() => {
    const origin = trackFocusOrigin();
    focusOriginRef.current = origin;
    return origin.stop;
  }, []);

  useEffect(() => {
    if (options.diveId) return;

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

    const runNavShortcut = (nav: NavShortcut, event: KeyboardEvent): boolean => {
      const ctx = optionsRef.current;
      switch (nav) {
        case "escape":
          ctx.chrome.setPopover(null);
          ctx.chrome.setSearchQuery("");
          ctx.setHoverCardId(null);
          ctx.selectionState.clearAllSelections({ includeEngaged: true });
          if (!ctx.readonlyRef.current) ctx.setToolFromKeyboard("select");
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
        case "open": {
          const onlyCardId = onlySelectedCard(ctx.selectionState.selectionRef.current);
          if (onlyCardId === undefined) return false;
          ctx.setDiveId(onlyCardId);
          break;
        }
        default:
          if (!stepToward(ctx, nav)) return false;
      }
      event.preventDefault();
      return true;
    };

    const runStructureShortcut = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent, lower: string): void => {
      const { inkSelection, selectedFrame } = ctx.selectionState.selectionRef.current;
      const lock = lower === "l";
      if (ctx.gestureRef.current || (!inkSelection.size && !(lock && selectedFrame))) return;
      event.preventDefault();
      ctx.selectionState.onStructure(lock ? "lock" : event.shiftKey ? "ungroup" : "group");
    };

    const handleMetaShortcut = (event: KeyboardEvent): void => {
      const ctx = optionsRef.current;
      if (event.altKey) return;
      const lower = event.key.toLowerCase();
      if (lower === "g" || (lower === "l" && event.shiftKey)) {
        runStructureShortcut(ctx, event, lower);
        return;
      }
      const action = META_ACTIONS.get(event.shiftKey ? `shift+${lower}` : lower);
      if (!action) return;
      event.preventDefault();
      action(ctx);
    };

    const handleToolShortcut = (event: KeyboardEvent): void => {
      const ctx = optionsRef.current;
      if (event.altKey) return;
      if (event.shiftKey) {
        if (event.code === "KeyX") ctx.setToolFromKeyboard("autoshape");
        else if (event.code === "KeyL") {
          event.preventDefault();
          ctx.chrome.tidyTreeRef.current();
        }
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "q") {
        ctx.setInstantUi(true);
        ctx.setLock(!ctx.toolLockedRef.current);
        return;
      }
      if (key === "9") {
        ctx.openImagePicker();
        return;
      }
      const nextTool = TOOL_KEYS.get(key);
      if (nextTool) ctx.setToolFromKeyboard(nextTool);
    };

    const runAnywhereShortcut = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent, nav: NavShortcut | null): boolean => {
      if (event.key === "Escape" && ctx.abortGestureRef.current()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return true;
      }
      const zoom = zoomShortcut(event);
      if (zoom !== null) {
        event.preventDefault();
        const rect = ctx.cameraController.rootRectRef.current;
        const view = { w: rect.width, h: rect.height };
        const base = ctx.cameraController.flightBase();
        ctx.cameraController.glideCamera(
          zoom === 0 ? resetZoom(base, view) : zoomStep(base, view, zoom),
        );
        return true;
      }
      if (nav !== "palette") return false;
      runNavShortcut(nav, event);
      return true;
    };

    const keyBelongsToFocus = (event: KeyboardEvent): boolean => {
      if (isEditableTarget(event.target)) return true;
      const pressKey = (event.key === "Enter" || event.code === "Space") && !event.metaKey && !event.ctrlKey;
      return pressKey && focusOriginRef.current?.presses(event) === true;
    };

    const runChordShortcut = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): boolean => {
      const historyAction = historyShortcut(event);
      if (historyAction) {
        event.preventDefault();
        ctx.setInstantUi(true);
        if (historyAction !== "undo" || !ctx.selectionState.undoCardDelete()) {
          ctx.stateRef.current[historyAction]();
        }
        return true;
      }
      if (!event.metaKey && !event.ctrlKey) return false;
      handleMetaShortcut(event);
      return true;
    };

    const runViewKey = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent, nav: NavShortcut | null): boolean => {
      if (event.code === "Space") {
        event.preventDefault();
        ctx.setSpaceHeld(true);
        return true;
      }
      if (nav !== "fit" && nav !== "escape" && nav !== "search" && nav !== "shortcuts") return false;
      runNavShortcut(nav, event);
      return true;
    };

    const runDelete = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): boolean => {
      if (event.key !== "Backspace" && event.key !== "Delete") return false;
      if (!ctx.selectionState.deleteSelection()) return false;
      event.preventDefault();
      return true;
    };

    const runNudge = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): boolean => {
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

    const runReorder = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent): boolean => {
      const { inkSelection: inkIds } = ctx.selectionState.selectionRef.current;
      if ((event.key !== "[" && event.key !== "]") || inkIds.size === 0) return false;
      event.preventDefault();
      const direction: ReorderDirection = event.key === "]" ? "forward" : "backward";
      ctx.selectionState.onReorder(direction);
      return true;
    };

    const runEditorShortcut = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent, nav: NavShortcut | null): void => {
      if (
        runChordShortcut(ctx, event) ||
        runViewKey(ctx, event, nav) ||
        runDelete(ctx, event) ||
        runNudge(ctx, event)
      ) {
        return;
      }
      if (nav !== null && runNavShortcut(nav, event)) return;
      if (runReorder(ctx, event)) return;
      handleToolShortcut(event);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      const ctx = optionsRef.current;
      const nav = navShortcut(event);
      if (runAnywhereShortcut(ctx, event, nav) || keyBelongsToFocus(event)) return;
      if (!ctx.readonlyRef.current) runEditorShortcut(ctx, event, nav);
      else if (nav !== null) runNavShortcut(nav, event);
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === "Space") optionsRef.current.setSpaceHeld(false);
    };
    const onBlur = (): void => optionsRef.current.setSpaceHeld(false);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [options.diveId]);
}
