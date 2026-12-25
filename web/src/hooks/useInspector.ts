import { useCallback, useRef, useState } from "react";
import type { PickedElement } from "../engine/bridge";
import type { Inspection } from "../engine/inspection";
import type { BoardStateHandle } from "./boardStateHandle";
import type { SelectionController } from "./useSelectionState";

export interface InspectorController {
  readonly inspection: Inspection | null;
  readonly inspectedId: string | null;
  readonly onInspect: (cardId: string | null) => void;
  readonly onPicked: (cardId: string, picked: PickedElement) => void;
  readonly onMeasure: () => void;
  readonly onClose: () => void;
}

export function useInspector(
  stateRef: React.RefObject<BoardStateHandle>,
  { inspectId, setInspectId }: Pick<SelectionController, "inspectId" | "setInspectId">,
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
      setInspection({ ...shown, measured: { element: picked.element, rect: picked.rect, from: picked.from.rect } });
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

  return { inspection, inspectedId: inspection?.cardId ?? null, onInspect, onPicked, onMeasure, onClose };
}
