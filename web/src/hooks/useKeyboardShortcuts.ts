import { useEffect, useRef } from "react";
import { TOOL_KEYS } from "../components/CollapsibleDock";
import { primitiveFrames } from "../engine/agentCanvas";
import { resetZoom, zoomStep } from "../engine/camera";
import { findDirectionalStop } from "../engine/cardOrder";
import { historyShortcut, zoomShortcut } from "../engine/interaction";
import { NUDGE_STEP, NUDGE_STEP_SHIFT, type ReorderDirection } from "../engine/rigging";
import { navShortcut, type NavShortcut } from "../engine/shortcuts";
import type { Tool } from "../types";
import type { useBoardState } from "../useBoardState";
import { ARROW_KEYS, isEditableTarget, NO_PRIMITIVES, type Drawer } from "./canvasHelpers";
import { trackFocusOrigin, type FocusOrigin } from "./focusOrigin";
import type { Gesture } from "./gestureTypes";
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

    /** Runs a navigation shortcut; false when it had nothing to act on, so the key falls through. */
    const runNavShortcut = (nav: NavShortcut, event: KeyboardEvent): boolean => {
      const ctx = optionsRef.current;
      const {
        selection: cardIds,
        inkSelection: inkIds,
        selectedFrame,
        engaged: engagedId,
      } = ctx.selectionState.selectionRef.current;

      if (nav === "escape") {
        ctx.chrome.setPopover(null);
        ctx.chrome.setSearchQuery("");
        ctx.setHoverCardId(null);
        ctx.selectionState.clearAllSelections({ includeEngaged: true });
        if (!ctx.readonlyRef.current) ctx.setToolFromKeyboard("select");
        event.preventDefault();
        return true;
      }
      if (nav === "palette") {
        ctx.preloadCommandPalette();
        ctx.chrome.setOverlay((current) => (current === "palette" ? null : "palette"));
      } else if (nav === "shortcuts") {
        ctx.chrome.setOverlay("shortcuts");
      } else if (nav === "search") {
        ctx.chrome.setPopover("search");
      } else if (nav === "fit") {
        ctx.cameraController.fit();
      } else if (nav === "open") {
        const onlyCardId = cardIds.size === 1 && inkIds.size === 0 ? [...cardIds][0] : undefined;
        if (onlyCardId === undefined) return false;
        ctx.setDiveId(onlyCardId);
      } else {
        if (inkIds.size > 0) return false;
        const present = ctx.stateRef.current.present();
        const activeCardId = engagedId ?? (cardIds.size === 1 ? ([...cardIds][0] ?? null) : null);
        const active =
          activeCardId !== null
            ? ({ kind: "card", id: activeCardId } as const)
            : selectedFrame !== null
              ? ({ kind: "frame", id: selectedFrame } as const)
              : null;
        const allFrames = [
          ...present.frames,
          ...primitiveFrames(present.primitives ?? NO_PRIMITIVES),
        ];
        const target = findDirectionalStop(present.cards, present.edges, allFrames, active, nav);
        if (!target) return false;
        if (target.kind === "card") ctx.focusCardRef.current(target.id);
        else ctx.focusFrameRef.current(target.id);
      }
      event.preventDefault();
      return true;
    };

    const handleMetaShortcut = (event: KeyboardEvent): void => {
      const ctx = optionsRef.current;
      const lower = event.key.toLowerCase();
      if (lower === "a" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        ctx.selectionState.selectAll();
      } else if (lower === "h" && event.shiftKey && !event.altKey) {
        event.preventDefault();
        ctx.setDrawer((current) => (current === "activity" ? null : "activity"));
      } else if (!event.altKey && (lower === "g" || (lower === "l" && event.shiftKey))) {
        const { inkSelection, selectedFrame } = ctx.selectionState.selectionRef.current;
        if (ctx.gestureRef.current || (!inkSelection.size && !(lower === "l" && selectedFrame))) return;
        event.preventDefault();
        ctx.selectionState.onStructure(lower === "l" ? "lock" : event.shiftKey ? "ungroup" : "group");
      } else if (lower === "d" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        ctx.selectionState.duplicateSelection();
      }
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

    const onKeyDown = (event: KeyboardEvent): void => {
      const ctx = optionsRef.current;
      // Escape mid-drag puts everything back where it was and swallows the key (no deselect, no dialog close).
      if (event.key === "Escape" && ctx.abortGestureRef.current()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      // ⌘+ / ⌘- / ⌘0 zoom the canvas from anywhere on the board (even mid-typing) instead of the browser page.
      const zoom = zoomShortcut(event);
      if (zoom !== null) {
        event.preventDefault();
        const rect = ctx.cameraController.rootRectRef.current;
        const view = { w: rect.width, h: rect.height };
        const base = ctx.cameraController.flightBase();
        ctx.cameraController.glideCamera(
          zoom === 0 ? resetZoom(base, view) : zoomStep(base, view, zoom),
        );
        return;
      }
      const nav = navShortcut(event);
      if (nav === "palette") {
        runNavShortcut(nav, event);
        return;
      }
      if (isEditableTarget(event.target)) return;
      const pressKey = (event.key === "Enter" || event.code === "Space") && !event.metaKey && !event.ctrlKey;
      if (pressKey && focusOriginRef.current?.presses(event)) return;
      if (ctx.readonlyRef.current) {
        if (nav !== null) runNavShortcut(nav, event);
        return;
      }
      const historyAction = historyShortcut(event);
      if (historyAction) {
        event.preventDefault();
        ctx.setInstantUi(true);
        if (historyAction !== "undo" || !ctx.selectionState.undoCardDelete()) {
          ctx.stateRef.current[historyAction]();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        handleMetaShortcut(event);
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        ctx.setSpaceHeld(true);
        return;
      }
      if (nav === "fit" || nav === "escape" || nav === "search" || nav === "shortcuts") {
        runNavShortcut(nav, event);
        return;
      }
      if (
        (event.key === "Backspace" || event.key === "Delete") &&
        ctx.selectionState.deleteSelection()
      ) {
        event.preventDefault();
        return;
      }
      const { selection: cardIds, inkSelection: inkIds } = ctx.selectionState.selectionRef.current;
      const step = event.shiftKey ? NUDGE_STEP_SHIFT : NUDGE_STEP;
      const arrow = ARROW_KEYS[event.key];
      const canNudge =
        arrow &&
        !event.altKey &&
        ctx.gestureRef.current === null &&
        (inkIds.size > 0 || (event.shiftKey && cardIds.size > 0));
      if (canNudge) {
        event.preventDefault();
        ctx.selectionState.nudge(arrow.x * step, arrow.y * step);
        return;
      }
      if (nav !== null && runNavShortcut(nav, event)) return;
      if ((event.key === "[" || event.key === "]") && inkIds.size > 0) {
        event.preventDefault();
        const direction: ReorderDirection = event.key === "]" ? "forward" : "backward";
        ctx.selectionState.onReorder(direction);
        return;
      }
      handleToolShortcut(event);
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
