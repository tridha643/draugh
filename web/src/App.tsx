import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { BoardHud, type HudRefs } from "./components/BoardHud";
import { loadCommandPalette } from "./components/panelLoaders";
import { CanvasStage } from "./components/CanvasStage";
import type { LaserOverlayHandle } from "./components/LaserOverlay";
import type { MinimapHandle } from "./components/Minimap";
import type { RiggingBoxHandle } from "./components/RiggingBox";
import type { SelectionOverlayHandle } from "./components/WorldOverlays";
import { loadArrowPrefs, saveArrowPrefs, type ArrowPrefs } from "./engine/arrowPrefs";
import { primitiveFrames } from "./engine/agentCanvas";
import type { FocusTarget } from "./engine/server-sync/deskEvents";
import { GLIDE_OMEGA_AUTO } from "./engine/camera";
import { orderCards } from "./engine/cardOrder";
import { liveDiveId } from "./engine/diveInk";
import { FRAME_LABEL_H } from "./engine/interaction";
import { targetLookup, type TargetLookup } from "./engine/notes";
import { createSnapTargetIndex, snapTargets } from "./engine/snap";
import type { ToastStore } from "./engine/toasts";
import type { BoardActivity } from "./engine/workspace";
import {
  AUTO_SELECT,
  ENGAGED_HINT,
  INSPECT_HINT,
  NO_PRIMITIVES,
  RESIZE_HINT,
  RIG_HINTS,
  TOOL_HINTS,
  type Drawer,
  type TextDraft,
  type WorkspaceNav,
} from "./hooks/canvasHelpers";
import type { Gesture } from "./hooks/gestureTypes";
import { useBoardChrome } from "./hooks/useBoardChrome";
import { useCameraController } from "./hooks/useCameraController";
import { useCanvasGestures, type CanvasRefs } from "./hooks/useCanvasGestures";
import { useCardInsertions } from "./hooks/useCardInsertions";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useNoteActions } from "./hooks/useNoteActions";
import { useSectionAnchors } from "./hooks/useSectionAnchors";
import { useSelectionState } from "./hooks/useSelectionState";
import type { ActiveInkOverlayHandle } from "./primitives/InkLayer";
import type { Tool } from "./types";
import type { Palette } from "../../src/domain/board-values";
import { useBoardState } from "./useBoardState";

export type { WorkspaceNav };

interface AppProps {
  /** Fixed for the life of this instance; switching boards remounts the whole canvas. */
  readonly boardId: string;
  /** Whether the left workspace rail is currently open, so camera framing stays clear of it. */
  readonly sidebarOpen?: boolean;
  /** Workspace-wide palette synced from `GET /v1/workspace` (cross-board live updates). */
  readonly workspacePalette?: Palette | null;
  /** Keeps the workspace shell in sync immediately when the local human picks a palette. */
  readonly onPaletteChange?: (palette: Palette) => void;
  /** A `workspace.updated` event arrived on this board's stream. */
  readonly onWorkspaceChange?: (activity: BoardActivity | null) => void;
  /** The board turned out read-only (public-read visitor or read-only embed). */
  readonly onReadonlyChange?: (readonly: boolean) => void;
  /** The workspace's one toast stack, shared with the sidebar so toasts queue instead of overlapping. */
  readonly toasts: ToastStore;
  /** Absent for read-only viewers, who have no sidebar. */
  readonly nav?: WorkspaceNav;
  /** A card to select and fly to once the board has loaded. */
  readonly revealCardId?: string | null;
  readonly onCardRevealed?: () => void;
}

export function App({
  boardId,
  sidebarOpen = false,
  workspacePalette,
  onPaletteChange,
  onWorkspaceChange,
  onReadonlyChange,
  toasts,
  nav,
  revealCardId = null,
  onCardRevealed,
}: AppProps): ReactElement {
  const appRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<MinimapHandle>(null);
  const activeInkRef = useRef<ActiveInkOverlayHandle>(null);
  const selectionOverlayRef = useRef<SelectionOverlayHandle>(null);
  const laserRef = useRef<LaserOverlayHandle>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const zoomTextRef = useRef<HTMLButtonElement>(null);
  const rigRef = useRef<RiggingBoxHandle>(null);
  const gestureRef = useRef<Gesture | null>(null);

  const canvasRefs = useMemo<CanvasRefs>(
    () => ({ rootRef, worldRef, activeInkRef, selectionOverlayRef, laserRef, rigRef }),
    [],
  );
  const hudRefs = useMemo<HudRefs>(() => ({ imageInputRef, zoomTextRef, minimapRef }), []);

  const [tool, setToolState] = useState<Tool>("select");
  const [toolLocked, setToolLocked] = useState(false);
  const [instantUi, setInstantUi] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [diveTarget, setDiveId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [hoverCardId, setHoverCardId] = useState<string | null>(null);

  const toolRef = useRef(tool);
  toolRef.current = tool;
  const toolLockedRef = useRef(toolLocked);
  toolLockedRef.current = toolLocked;

  const [initialArrowPrefs] = useState(loadArrowPrefs);
  const arrowPrefsRef = useRef<ArrowPrefs>(initialArrowPrefs);
  const rememberArrow = useCallback((patch: ArrowPrefs) => {
    arrowPrefsRef.current = { ...arrowPrefsRef.current, ...patch };
    saveArrowPrefs(arrowPrefsRef.current);
  }, []);

  /** Mid-gesture or camera in motion: the selection toolbar fades out until release. */
  const [interacting, setInteracting] = useState(false);
  const interactRef = useRef({ gesture: false, camera: false });
  const syncInteracting = useCallback(() => {
    const active = interactRef.current.gesture || interactRef.current.camera;
    setInteracting((previous) => (previous === active ? previous : active));
  }, []);

  const onCameraMovingChange = useCallback(
    (moving: boolean) => {
      if (interactRef.current.camera === moving) return;
      interactRef.current.camera = moving;
      const world = worldRef.current;
      if (world) {
        if (moving) world.dataset.moving = "true";
        else delete world.dataset.moving;
      }
      syncInteracting();
    },
    [syncInteracting],
  );

  const onGestureInteractingChange = useCallback(
    (active: boolean) => {
      if (interactRef.current.gesture === active) return;
      interactRef.current.gesture = active;
      syncInteracting();
    },
    [syncInteracting],
  );

  const setToolFromPointer = useCallback((next: Tool) => {
    setInstantUi(false);
    setToolState(next);
  }, []);

  const setToolFromKeyboard = useCallback((next: Tool) => {
    setInstantUi(true);
    setToolState(next);
  }, []);

  const getPresentBoardRef = useRef<() => ReturnType<typeof useBoardState>["board"]>(
    () => ({ cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 }),
  );
  const getPresentBoard = useCallback(() => getPresentBoardRef.current(), []);

  const cameraController = useCameraController({
    boardId,
    sidebarOpen,
    activityOpen: drawer === "activity",
    timelineOpen: drawer === "timeline",
    rootRef,
    worldRef,
    minimapRef,
    zoomTextRef,
    gestureRef,
    onCameraMovingChange,
    setInstantUi,
    getPresentBoard,
  });

  const focusHandlerRef = useRef<(target: FocusTarget) => void>(() => undefined);
  const focusCardRef = useRef<(cardId: string) => void>(() => undefined);
  const focusFrameRef = useRef<(frameId: string) => void>(() => undefined);
  const onFocusEvent = useCallback((target: FocusTarget) => focusHandlerRef.current(target), []);

  const state = useBoardState(
    boardId,
    cameraController.restoreCamera,
    onFocusEvent,
    onWorkspaceChange,
    workspacePalette,
    onPaletteChange,
  );
  const { board, client } = state;
  const stateRef = useRef(state);
  stateRef.current = state;
  getPresentBoardRef.current = state.present;

  const readonlyRef = useRef(state.readonly);
  readonlyRef.current = state.readonly;
  useEffect(() => {
    if (state.readonly) setToolState("hand");
    onReadonlyChange?.(state.readonly);
  }, [state.readonly, onReadonlyChange]);

  const showToast = useCallback((text: string) => void toasts.show({ text }), [toasts]);

  const diveId = liveDiveId(diveTarget, board.cards);
  useEffect(() => {
    if (diveTarget === null || diveId !== null) return;
    setDiveId(null);
    showToast("That card was deleted — Deep Dive closed");
  }, [diveTarget, diveId, showToast]);
  const diveIdRef = useRef(diveId);
  diveIdRef.current = diveId;

  const afterCreate = useCallback((): boolean => {
    if (toolLockedRef.current || !AUTO_SELECT.has(toolRef.current)) return false;
    setToolFromPointer("select");
    return true;
  }, [setToolFromPointer]);

  const sectionAnchors = useSectionAnchors(state);
  const selectionState = useSelectionState({ stateRef, toasts, rememberArrow });
  const noteActions = useNoteActions({
    board,
    stateRef,
    worldRef,
    cameraRef: cameraController.cameraRef,
    revealFrame: cameraController.revealFrame,
    selectionState,
    afterCreate,
    showToast,
  });
  const cardInsertions = useCardInsertions({
    stateRef,
    readonlyRef,
    client,
    cameraController,
    selectionState,
    arrowPrefsRef,
    showToast,
  });

  // ── shared board projections ──────────────────────────────────────────────
  const { selection, inkSelection, engaged, inspectId } = selectionState;
  const { anchored, resolvedBoard } = sectionAnchors;

  const frames = useMemo(
    () => new Map(board.cards.map((card) => [card.id, card.frame])),
    [board.cards],
  );
  const selectedCards = useMemo(
    () => board.cards.filter((card) => selection.has(card.id)),
    [board.cards, selection],
  );
  const selectedShapes = useMemo(
    () =>
      anchored.ink.filter(
        (shape) => inkSelection.has(shape.id) && !anchored.hiddenIds.has(shape.id),
      ),
    [anchored, inkSelection],
  );
  const hoverTargetIndex = useMemo(
    () =>
      tool === "arrow" || tool === "line" ? createSnapTargetIndex(snapTargets(resolvedBoard)) : null,
    [resolvedBoard, tool],
  );
  const targets: TargetLookup = useMemo(
    () =>
      targetLookup({
        cards: board.cards,
        ink: anchored.ink,
        frames: board.frames,
        edges: board.edges,
        primitives: board.primitives ?? NO_PRIMITIVES,
      }),
    [board.cards, anchored.ink, board.frames, board.edges, board.primitives],
  );
  const orderedCards = useMemo(
    () => orderCards(board.cards, board.edges),
    [board.cards, board.edges],
  );

  const openImagePicker = useCallback(() => imageInputRef.current?.click(), []);
  const preloadCommandPalette = useCallback(() => void loadCommandPalette(), []);
  const setLock = useCallback(
    (on: boolean) => {
      setToolLocked(on);
      toasts.show({ text: on ? "Tool lock on" : "Tool lock off", key: "tool-lock" });
    },
    [toasts],
  );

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

  const chrome = useBoardChrome({
    boardId,
    sidebarOpen,
    state,
    stateRef,
    appRef,
    worldRef,
    camera: cameraController,
    selection: selectionState,
    insertions: cardInsertions,
    orderedCards,
    focusCard,
    focusFrame,
    toasts,
    showToast,
    nav,
    openImagePicker,
    setToolFromPointer,
    setInstantUi,
    drawer,
    setDrawer,
    toolLockedRef,
    setLock,
  });

  const gestures = useCanvasGestures({
    state,
    board,
    tool,
    spaceHeld,
    diveId,
    searchOpen: chrome.searchOpen,
    frames,
    targets,
    selectedCards,
    selectedShapes,
    hoverTargetIndex,
    refs: canvasRefs,
    gestureRef,
    arrowPrefsRef,
    cameraController,
    selectionState,
    sectionAnchors,
    onGestureInteractingChange,
    setHoverCardId,
    setTextDraft,
    textDraft,
    afterCreate,
    startNote: noteActions.startNote,
    connectCards: cardInsertions.connectCards,
  });

  useKeyboardShortcuts({
    diveId,
    stateRef,
    readonlyRef,
    toolLockedRef,
    gestureRef,
    abortGestureRef: gestures.abortGestureRef,
    focusCardRef,
    focusFrameRef,
    chrome,
    cameraController,
    selectionState,
    setSpaceHeld,
    setInstantUi,
    setToolFromKeyboard,
    setLock,
    setDiveId,
    setHoverCardId,
    setDrawer,
    openImagePicker,
    preloadCommandPalette,
  });

  /** `focus_viewport` from an agent: ignored mid-gesture, while typing text, and in Deep Dive. */
  focusHandlerRef.current = (target: FocusTarget): void => {
    if (gestureRef.current || diveId || textDraft) return;
    const frame = target.cardId
      ? state.present().cards.find((card) => card.id === target.cardId)?.frame
      : undefined;
    const bounds = frame ?? target.bounds;
    if (bounds) cameraController.glideToBounds(bounds, undefined, GLIDE_OMEGA_AUTO);
  };

  /** While Deep Dive is open, jump the hidden canvas camera immediately so the modal backdrop never re-blurs per frame. */
  const onNavigateDive = useCallback(
    (cardId: string) => {
      setDiveId(cardId);
      const card = stateRef.current.present().cards.find((candidate) => candidate.id === cardId);
      if (!card) return;
      selectionState.selectOnlyCard(cardId);
      cameraController.stopCameraMotion();
      cameraController.snapToBounds(card.frame, 72);
    },
    [cameraController, selectionState],
  );

  const onContentHeight = useCallback((cardId: string, height: number) => {
    const boardState = stateRef.current;
    if (diveIdRef.current === cardId || boardState.draggingRef.current.has(cardId)) return;
    boardState.applyAutoFitHeight(cardId, height);
  }, []);

  const onUndoBtn = useCallback(() => {
    setInstantUi(false);
    stateRef.current.undo();
  }, []);

  const onRedoBtn = useCallback(() => {
    setInstantUi(false);
    stateRef.current.redo();
  }, []);

  const onCloseDive = useCallback(() => setDiveId(null), []);
  const onReverted = useCallback(() => void stateRef.current.refresh(), []);

  const rigging =
    tool === "select" &&
    !textDraft &&
    engaged === null &&
    (selectedCards.length > 0 || selectedShapes.length > 0);
  const dockHint = resolveDockHint(inspectId, engaged, gestures.rigActive, tool);
  const aboveDock =
    chrome.popover !== null || (chrome.stageFree && (tool === "note" || dockHint !== null));

  return (
    <div
      ref={appRef}
      className="app"
      data-readonly={state.readonly || undefined}
      data-stacked={chrome.stacked || undefined}
      data-popover={aboveDock || undefined}
    >
      <CanvasStage
        state={state}
        refs={canvasRefs}
        camera={cameraController}
        selection={selectionState}
        anchors={sectionAnchors}
        notes={noteActions}
        insertions={cardInsertions}
        gestures={gestures}
        tool={tool}
        spaceHeld={spaceHeld}
        diveId={diveId}
        hoverCardId={hoverCardId}
        interacting={interacting}
        searchMatches={chrome.searchMatches}
        frames={frames}
        targets={targets}
        selectedCards={selectedCards}
        selectedShapes={selectedShapes}
        textDraft={textDraft}
        rigging={rigging}
        onExpandCard={setDiveId}
        onNotify={showToast}
        onContentHeight={onContentHeight}
      />

      <BoardHud
        state={state}
        camera={cameraController}
        selection={selectionState}
        anchors={sectionAnchors}
        notes={noteActions}
        insertions={cardInsertions}
        gestures={gestures}
        chrome={chrome}
        refs={hudRefs}
        tool={tool}
        toolLocked={toolLocked}
        instantUi={instantUi}
        interacting={interacting}
        dockHint={dockHint}
        drawer={drawer}
        diveId={diveId}
        textDraft={textDraft}
        rigging={rigging}
        selectedCards={selectedCards}
        selectedShapes={selectedShapes}
        frames={frames}
        targets={targets}
        orderedCards={orderedCards}
        onTool={setToolFromPointer}
        onFocusCard={focusCard}
        onUndo={onUndoBtn}
        onRedo={onRedoBtn}
        onNavigateDive={onNavigateDive}
        onCloseDive={onCloseDive}
        onNotify={showToast}
        onReverted={onReverted}
      />
    </div>
  );
}

function resolveDockHint(
  inspectId: string | null,
  engaged: string | null,
  rigActive: ReturnType<typeof useCanvasGestures>["rigActive"],
  tool: Tool,
): string | null {
  if (inspectId !== null) return INSPECT_HINT;
  if (engaged !== null) return ENGAGED_HINT;
  if (rigActive?.startsWith("waypoint-")) return "Alt-drag to add a point · Double-click to remove";
  if (rigActive !== null) return RIG_HINTS[rigActive] ?? RESIZE_HINT;
  return TOOL_HINTS[tool] ?? null;
}
