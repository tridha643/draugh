import { useCallback, useEffect, useRef, type RefObject } from "react";
import { selectionBounds } from "./engine/inkShapeBounds";
import { MAX_ZOOM, noteWritingCamera, phoneInsets, type Camera } from "./engine/camera";
import { openNoteBoxes, type TargetLookup } from "./engine/noteTargetBounds";
import type { FocusTarget } from "./engine/server-sync/deskEvents";
import { GLIDE_OMEGA_AUTO, GLIDE_OMEGA_KEY } from "./engine/cameraMotion";
import { FRAME_LABEL_H } from "./engine/canvasFrames";
import { findBoardFrame, selectedBoardBounds } from "./hooks/boardBounds";
import type { Card, InkShape } from "./types";
import type { TextDraft } from "./hooks/textDraft";
import type { Gesture } from "./hooks/gestureTypes";
import type { CameraController } from "./hooks/useCameraController";
import type { SelectionController } from "./hooks/useSelectionState";
import type { useBoardState } from "./hooks/useBoardState";

const isSameCamera = (a: Camera, b: Camera): boolean => Math.hypot(a.x - b.x, a.y - b.y) < 1 && Math.abs(a.z - b.z) < 0.001;

export function useBoardFocus({
  stateRef,
  worldRef,
  cameraController,
  selectionState,
  gestureRef,
  focusHandlerRef,
  diveId,
  textDraft,
  state,
  targets,
  selectedCards,
  selectedShapes,
  revealCardId,
  onCardRevealed,
}: {
  readonly stateRef: RefObject<ReturnType<typeof useBoardState>>;
  readonly worldRef: RefObject<HTMLDivElement | null>;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly gestureRef: RefObject<Gesture | null>;
  readonly focusHandlerRef: RefObject<(target: FocusTarget) => void>;
  readonly diveId: string | null;
  readonly textDraft: TextDraft | null;
  readonly state: ReturnType<typeof useBoardState>;
  readonly targets: TargetLookup;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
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

  const { editingNote } = selectionState;
  const noteVisitRef = useRef<{ readonly from: Camera; readonly to: Camera } | null>(null);
  // why: only starting and ending a note move the camera, so typing or panning in between never fights it.
  useEffect(() => {
    const { cameraRef, glideCamera, viewport } = cameraController;
    const visit = noteVisitRef.current;
    if (editingNote === null) {
      noteVisitRef.current = null;
      if (visit && isSameCamera(cameraRef.current, visit.to)) glideCamera(visit.from);
      return;
    }
    const note = openNoteBoxes(state.board.marks, targets).find(({ key }) => key === editingNote);
    if (!note) return;
    const to = noteWritingCamera(note.box, cameraRef.current, viewport, cameraController.chromeInsetsRef.current);
    if (isSameCamera(cameraRef.current, to)) return;
    if (phoneInsets(viewport)) noteVisitRef.current = { from: visit?.from ?? cameraRef.current, to };
    glideCamera(to);
  }, [editingNote]);

  const focusFrame = useCallback(
    (frameId: string) => {
      const frame = findBoardFrame(stateRef.current.present(), frameId);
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

  const isCameraFreeRef = useRef<() => boolean>(() => true);
  isCameraFreeRef.current = () => !gestureRef.current && !diveId && !textDraft;
  focusHandlerRef.current = (target: FocusTarget): void => {
    const cardFrame = (cardId: string) => stateRef.current.present().cards.find((card) => card.id === cardId)?.frame;
    const { steps } = target;
    if (steps) {
      const stage = { world: worldRef.current, camera: cameraController, cardFrame, isCameraFree: () => isCameraFreeRef.current() };
      void import("./hooks/penExplain").then(({ explainWithPen }) => explainWithPen(steps, stage));
      return;
    }
    if (!isCameraFreeRef.current()) return;
    const frame = target.cardId ? cardFrame(target.cardId) : undefined;
    const bounds = frame ?? target.bounds;
    if (bounds) cameraController.glideToBounds(bounds, undefined, GLIDE_OMEGA_AUTO);
  };

  const fitSelection = (): boolean => {
    const cardsAndInk = selectionBounds(selectedCards, selectedShapes);
    const bounds = selectedBoardBounds(state.board, selectionState, cardsAndInk, targets);
    if (!bounds) return false;
    cameraController.glideToBounds(bounds, 72, GLIDE_OMEGA_KEY, MAX_ZOOM);
    return true;
  };

  return { fitSelection, focusCard, focusCardRef, focusFrame, focusFrameRef };
}
