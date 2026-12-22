import { useCallback, useEffect, useRef, type RefObject } from "react";
import { primitiveFrames } from "./engine/agentCanvas";
import type { FocusTarget } from "./engine/server-sync/deskEvents";
import { GLIDE_OMEGA_AUTO } from "./engine/cameraMotion";
import { FRAME_LABEL_H } from "./engine/canvasFrames";
import { NO_PRIMITIVES } from "./hooks/emptyCollections";
import type { TextDraft } from "./hooks/textDraft";
import type { Gesture } from "./hooks/gestureTypes";
import type { CameraController } from "./hooks/useCameraController";
import type { SelectionController } from "./hooks/useSelectionState";
import type { useBoardState } from "./useBoardState";

export function useBoardFocus({
  stateRef,
  cameraController,
  selectionState,
  gestureRef,
  focusHandlerRef,
  diveId,
  textDraft,
  state,
  revealCardId,
  onCardRevealed,
}: {
  readonly stateRef: RefObject<ReturnType<typeof useBoardState>>;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly gestureRef: RefObject<Gesture | null>;
  readonly focusHandlerRef: RefObject<(target: FocusTarget) => void>;
  readonly diveId: string | null;
  readonly textDraft: TextDraft | null;
  readonly state: ReturnType<typeof useBoardState>;
  readonly revealCardId: string | null;
  readonly onCardRevealed: (() => void) | undefined;
}) {
  const focusCardRef = useRef<(cardId: string) => void>(() => undefined);
  const focusFrameRef = useRef<(frameId: string) => void>(() => undefined);

  const focusCard = useCallback(
    (cardId: string) => {
      const card = stateRef.current.present().cards.find((candidate) => candidate.id === cardId);
      if (!card) return;
      selectionState.selectOnlyCard(cardId);
      cameraController.glideToBounds(card.frame, 72);
    },
    [cameraController, selectionState],
  );
  focusCardRef.current = focusCard;
  useEffect(() => {
    if (!state.loaded || revealCardId === null) return;
    focusCard(revealCardId);
    onCardRevealed?.();
  }, [focusCard, onCardRevealed, revealCardId, state.loaded]);

  const focusFrame = useCallback(
    (frameId: string) => {
      const present = stateRef.current.present();
      const frame =
        present.frames.find((candidate) => candidate.id === frameId) ??
        primitiveFrames(present.primitives ?? NO_PRIMITIVES).find(
          (candidate) => candidate.id === frameId,
        );
      if (!frame) return;
      selectionState.selectOnlyFrame(frameId);
      cameraController.glideToBounds(
        {
          x: frame.x,
          y: frame.y - FRAME_LABEL_H,
          w: frame.w,
          h: frame.h + FRAME_LABEL_H,
        },
        72,
      );
    },
    [cameraController, selectionState],
  );
  focusFrameRef.current = focusFrame;

  focusHandlerRef.current = (target: FocusTarget): void => {
    if (gestureRef.current || diveId || textDraft) return;
    const frame = target.cardId
      ? state.present().cards.find((card) => card.id === target.cardId)?.frame
      : undefined;
    const bounds = frame ?? target.bounds;
    if (bounds) cameraController.glideToBounds(bounds, undefined, GLIDE_OMEGA_AUTO);
  };

  return { focusCard, focusCardRef, focusFrame, focusFrameRef };
}
