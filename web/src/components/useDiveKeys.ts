import { useEffect, useRef, type RefObject } from "react";
import { findTrustedSourceFrame } from "../engine/frameTrust";
import { parseBridgeMessage } from "../engine/bridge";
import { cardSandboxOrigin } from "../engine/server-sync/cardUrls";
import type { CardNeighborhood } from "../engine/cardOrder";
import { diveKeyAction, type DiveKeyAction } from "../engine/diveInk";
import type { Card } from "../types";

const KEY_SCROLL_PX = 80;

const isTextEntry = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));

interface DiveActions {
  readonly close: () => void;
  readonly closePicker: () => void;
  readonly navigateTo: (nextId: string) => void;
  readonly goBack: () => void;
  readonly undoStroke: () => boolean;
  readonly scrollArtifact: (dy: number) => void;
  readonly pickerOpen: boolean;
  readonly nav: CardNeighborhood;
}

function runDiveAction(a: DiveActions, action: Exclude<DiveKeyAction, "undo">): void {
  const step = { prev: a.nav.prev, next: a.nav.next, parent: a.nav.parent, child: a.nav.children[0] ?? null };
  if (action === "back") a.goBack();
  else if (action === "scroll-up" || action === "scroll-down") a.scrollArtifact(action === "scroll-up" ? -KEY_SCROLL_PX : KEY_SCROLL_PX);
  else {
    const target = step[action];
    if (target) a.navigateTo(target.card.id);
  }
}

export function useDiveKeys(actions: DiveActions, rootRef: RefObject<HTMLDivElement | null>, card: Card): void {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const diveExpectedOriginRef = useRef(cardSandboxOrigin(card));
  diveExpectedOriginRef.current = cardSandboxOrigin(card);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const a = actionsRef.current;
      if (e.key === "Escape") {
        if (a.pickerOpen) a.closePicker();
        else a.close();
        return;
      }
      const action = diveKeyAction(e, isTextEntry(e.target) || a.pickerOpen);
      if (action === null) return;
      if (action === "undo") {
        if (a.undoStroke()) e.preventDefault();
        return;
      }
      e.preventDefault();
      runDiveAction(a, action);
    };
    const onMessage = (e: MessageEvent): void => {
      const frames = [...(rootRef.current?.querySelectorAll("iframe") ?? [])];
      if (findTrustedSourceFrame(e, frames, diveExpectedOriginRef.current) !== null && parseBridgeMessage(e.data)?.kind === "escape") {
        actionsRef.current.close();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMessage);
    };
  }, []);
}
