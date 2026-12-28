import { useCallback, useRef, useState } from "react";
import type { PickedElement } from "../engine/bridge";
import { mainRevOf } from "../engine/cardOrder";
import { findNote } from "../engine/notes";
import { staleReason, type Inspection } from "../engine/staleInspection";
import type { BoardStateHandle } from "./boardStateHandle";
import type { SelectionController } from "./useSelectionState";

export interface InspectorController {
  readonly inspection: Inspection | null;
  readonly inspectedId: string | null;
  readonly onInspect: (cardId: string | null) => void;
  readonly onPicked: (cardId: string, picked: PickedElement) => void;
  readonly onMeasure: () => void;
  readonly onAddNote: () => void;
  readonly onClose: () => void;
}

function isOutOfDate(shown: Inspection, { palette, present }: BoardStateHandle): boolean {
  const { cards } = present();
  const card = cards.find(({ id }) => id === shown.cardId);
  return !card || staleReason(shown, card, mainRevOf(cards, card), palette) !== null;
}

export function useInspector(
  stateRef: React.RefObject<BoardStateHandle>,
  { inspectId, setInspectId, editingNote, focusMark }: Pick<SelectionController, "inspectId" | "setInspectId" | "editingNote" | "focusMark">,
  addNote: (cardId: string, picked: PickedElement) => void,
): InspectorController {
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const latest = useRef({ inspectId, inspection });
  latest.current = { inspectId, inspection };

  const onInspect = useCallback((cardId: string | null) => {
    if (cardId !== null) setInspection(null);
    setInspectId(cardId);
  }, [setInspectId]);

  const onPicked = useCallback((cardId: string, picked: PickedElement) => {
    const { inspectId: asked, inspection: shown } = latest.current;
    // why: any script in a Card can post a pick, so only the Card the person is inspecting may answer.
    if (asked !== cardId) return;
    if (picked.from) {
      // why: a pick that crosses a new Inspect click can leave the page holding another element, so start over.
      if (shown?.picked.element.selector !== picked.from.selector) return setInspection(null);
      if (!isOutOfDate(shown, stateRef.current)) setInspection({ ...shown, measured: { element: picked.element, rect: picked.rect, from: picked.from.rect } });
    } else {
      const { palette, present } = stateRef.current;
      const card = present().cards.find((candidate) => candidate.id === cardId);
      if (!card) return;
      setInspection({ cardId, picked, w: card.frame.w, h: card.frame.h, palette, measured: null });
    }
    setInspectId(null);
  }, [setInspectId, stateRef]);

  const onMeasure = useCallback(() => setInspectId(latest.current.inspection?.cardId ?? null), [setInspectId]);

  const onClose = useCallback(() => {
    setInspection(null);
    setInspectId(null);
  }, [setInspectId]);

  const onAddNote = useCallback(() => {
    const { inspection: shown } = latest.current;
    const state = stateRef.current;
    if (!shown || state.readonly || isOutOfDate(shown, state)) return;
    addNote(shown.cardId, shown.picked);
    onClose();
  }, [addNote, onClose, stateRef]);

  const openNote = findNote(stateRef.current.board.marks, editingNote ?? focusMark ?? "");
  // why: the page outlines the picked element only while its Card counts as inspected, and a new pick must start without one.
  const commentedId = inspectId === null && openNote?.element ? openNote.cardId : null;

  return { inspection, inspectedId: inspection?.cardId ?? commentedId, onInspect, onPicked, onMeasure, onAddNote, onClose };
}
