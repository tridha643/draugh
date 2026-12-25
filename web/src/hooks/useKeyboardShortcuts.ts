import { useEffect, useRef } from "react";
import { hasOpenDialog } from "../host";
import { TOOL_KEYS } from "../engine/dockTools";
import { resetZoom, zoomStep } from "../engine/camera";
import { historyShortcut, zoomShortcut, navShortcut, type NavShortcut } from "../engine/shortcuts";
import { isEditableTarget } from "./editableTarget";
import { trackFocusOrigin, type FocusOrigin } from "./focusOrigin";
import type { UseKeyboardShortcutsOptions } from "./keyboardShortcutOptions";
import { runNavShortcut } from "./navigationShortcuts";
import { handleMetaShortcut, runDelete, runNudge, runReorder } from "./selectionShortcuts";

function canFitSelection(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.isComposing && !(event.target instanceof HTMLSelectElement);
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
      runNavShortcut(optionsRef.current, nav, event);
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
      handleMetaShortcut(optionsRef.current, event);
      return true;
    };

    const runViewKey = (ctx: UseKeyboardShortcutsOptions, event: KeyboardEvent, nav: NavShortcut | null): boolean => {
      if (event.code === "Space") {
        event.preventDefault();
        ctx.setSpaceHeld(true);
        return true;
      }
      if (nav !== "fit" && nav !== "fit-selection" && nav !== "escape" && nav !== "search" && nav !== "shortcuts") return false;
      runNavShortcut(optionsRef.current, nav, event);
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
      if (nav !== null && runNavShortcut(optionsRef.current, nav, event)) return;
      if (runReorder(ctx, event)) return;
      handleToolShortcut(event);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (hasOpenDialog()) return;
      const ctx = optionsRef.current;
      const nav = navShortcut(event);
      if (runAnywhereShortcut(ctx, event, nav) || keyBelongsToFocus(event)) return;
      if (nav === "fit-selection" && !canFitSelection(event)) return;
      if (!ctx.readonlyRef.current) runEditorShortcut(ctx, event, nav);
      else if (nav !== null) runNavShortcut(optionsRef.current, nav, event);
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
