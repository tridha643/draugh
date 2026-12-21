import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  anchorSamplePoint,
  buildSectionAnchor,
  fitSectionShapes,
  resolveBoardInk,
  supportsSectionAnchor,
  watchListsByCard,
  type CardAnchorLayout,
} from "../engine/sectionAnchor";
import { resolveCardAnchor, watchCardAnchors } from "../primitives/ArtifactCard";
import type { Board, Card, InkShape, SectionAnchor } from "../types";
import type { useBoardState } from "../useBoardState";
import { DIVE_MARK_SETTLE_MS } from "./canvasHelpers";

type BoardStateHandle = ReturnType<typeof useBoardState>;

export interface SectionAnchorsController {
  readonly anchorLayouts: ReadonlyMap<string, CardAnchorLayout>;
  readonly anchorLayoutsRef: React.RefObject<ReadonlyMap<string, CardAnchorLayout>>;
  readonly anchored: ReturnType<typeof resolveBoardInk>;
  readonly resolvedBoard: Board;
  readonly onAnchorLayout: (cardId: string, layout: CardAnchorLayout) => void;
  readonly resolveAndPatchAnchor: (shape: InkShape, card: Card) => void;
  readonly onDiveStroke: (shape: InkShape) => void;
  readonly onDiveStrokeAnchor: (shapeId: string, cardId: string, anchor: SectionAnchor) => void;
  readonly onDiveUndoStroke: (shapeId: string) => void;
  readonly onDiveMark: (cardId: string, shapeIds: readonly string[]) => void;
}

export function useSectionAnchors(state: BoardStateHandle): SectionAnchorsController {
  const { board, fitShapes, patchShapeAnchor } = state;
  const stateRef = useRef(state);
  stateRef.current = state;

  const [anchorLayouts, setAnchorLayouts] = useState<ReadonlyMap<string, CardAnchorLayout>>(
    () => new Map(),
  );
  const anchorLayoutsRef = useRef<ReadonlyMap<string, CardAnchorLayout>>(anchorLayouts);
  anchorLayoutsRef.current = anchorLayouts;

  const onAnchorLayout = useCallback((cardId: string, layout: CardAnchorLayout) => {
    setAnchorLayouts((previous) => {
      const next = new Map(previous);
      next.set(cardId, layout);
      anchorLayoutsRef.current = next;
      return next;
    });
  }, []);

  const watchedAnchorSigRef = useRef(new Map<string, string>());
  useEffect(() => {
    const previousSigs = watchedAnchorSigRef.current;
    return () => {
      for (const cardId of previousSigs.keys()) watchCardAnchors(cardId, []);
      previousSigs.clear();
    };
  }, []);

  useEffect(() => {
    const previousSigs = watchedAnchorSigRef.current;
    const lists = watchListsByCard(board.ink);
    const seenCardIds = new Set<string>();
    for (const card of board.cards) {
      if (!supportsSectionAnchor(card)) continue;
      seenCardIds.add(card.id);
      const watchList = lists.get(card.id) ?? [];
      const signature = watchList.map((entry) => entry.key).join("\x1f");
      if ((previousSigs.get(card.id) ?? "") !== signature) {
        if (signature) previousSigs.set(card.id, signature);
        else previousSigs.delete(card.id);
        watchCardAnchors(card.id, watchList);
      }
    }
    for (const cardId of [...previousSigs.keys()]) {
      if (!seenCardIds.has(cardId)) {
        previousSigs.delete(cardId);
        watchCardAnchors(cardId, []);
      }
    }
  }, [board.cards, board.ink]);

  // Agent-pinned section boxes carry `fitPadding` until this browser measures their element; fit and persist them once.
  useEffect(() => {
    const fitted = fitSectionShapes(board.ink, board.cards, anchorLayouts);
    if (fitted.length > 0) fitShapes(fitted);
  }, [board.ink, board.cards, anchorLayouts, fitShapes]);

  const anchored = useMemo(
    () => resolveBoardInk(board.ink, board.cards, anchorLayouts, board.frames),
    [board.ink, board.cards, anchorLayouts, board.frames],
  );
  const resolvedBoard = useMemo(
    () => (anchored.ink === board.ink ? board : { ...board, ink: anchored.ink }),
    [board, anchored.ink],
  );

  const resolveAndPatchAnchor = useCallback(
    (shape: InkShape, card: Card) => {
      if (!supportsSectionAnchor(card)) return;
      const sample = anchorSamplePoint(shape, card.frame);
      const anchorNow = () => stateRef.current.present().ink.find((s) => s.id === shape.id)?.sectionAnchor;
      const asked = anchorNow();
      void resolveCardAnchor(card.id, sample).then((resolved) => {
        // Every move and undo changes the anchor, so this answer may be for a spot the shape has left.
        if (!resolved?.selector || !resolved.rect || anchorNow() !== asked) return;
        const anchor = buildSectionAnchor(shape, card.frame, {
          selector: resolved.selector,
          textSnippet: resolved.textSnippet,
          rect: resolved.rect,
          scrollTop: resolved.scrollTop,
        });
        patchShapeAnchor(shape.id, card.id, anchor);
      });
    },
    [patchShapeAnchor],
  );

  /** A Deep Dive pen stroke lands on the board as ink: one undoable step, saved with the canvas. */
  const onDiveStroke = useCallback((shape: InkShape) => {
    const boardState = stateRef.current;
    const present = boardState.present();
    boardState.commitBoard({ ...present, ink: [...present.ink, shape] });
  }, []);

  const onDiveStrokeAnchor = useCallback(
    (shapeId: string, cardId: string, anchor: SectionAnchor) => {
      stateRef.current.patchShapeAnchor(shapeId, cardId, anchor);
    },
    [],
  );

  const onDiveUndoStroke = useCallback((shapeId: string) => {
    const boardState = stateRef.current;
    const present = boardState.present();
    if (present.ink.some((shape) => shape.id === shapeId)) {
      boardState.commitBoard({
        ...present,
        ink: present.ink.filter((shape) => shape.id !== shapeId),
      });
    }
  }, []);

  const diveMarkTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = diveMarkTimersRef.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  /**
   * Leaving a card in Deep Dive: the strokes drawn on it go to the agent as one red-pen mark. The mark waits
   * `DIVE_MARK_SETTLE_MS` so the card's document is back at its board width and each stroke sits where the board shows it.
   */
  const onDiveMark = useCallback((cardId: string, shapeIds: readonly string[]) => {
    const ids = new Set(shapeIds);
    const timers = diveMarkTimersRef.current;
    const timer = setTimeout(() => {
      timers.delete(timer);
      const boardState = stateRef.current;
      const present = boardState.present();
      if (!present.cards.some((card) => card.id === cardId)) return;
      const drawn = resolveBoardInk(
        present.ink,
        present.cards,
        anchorLayoutsRef.current,
        present.frames,
      ).ink.filter((shape) => ids.has(shape.id));
      if (drawn.length === 0) return;
      void import("../engine/generate").then(({ penMark }) =>
        boardState.client.postRegionMark(penMark(cardId, drawn)).then((markId) => {
          if (!markId) return;
          boardState.tagMarkInk(ids, markId);
          void boardState.refresh();
        }),
      );
    }, DIVE_MARK_SETTLE_MS);
    timers.add(timer);
  }, []);

  return {
    anchorLayouts,
    anchorLayoutsRef,
    anchored,
    resolvedBoard,
    onAnchorLayout,
    resolveAndPatchAnchor,
    onDiveStroke,
    onDiveStrokeAnchor,
    onDiveUndoStroke,
    onDiveMark,
  };
}
