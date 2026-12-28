import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { BoardHud } from "./components/BoardHud";
import type { HudRefs } from "./components/boardHudProps";
import { loadCommandPalette } from "./components/panelLoaders";
import { usePanelPreload } from "./components/usePanelPreload";
import { CanvasStage } from "./components/CanvasStage";
import { BoardInspector } from "./components/BoardInspector";
import type { LaserOverlayHandle, MinimapHandle, RiggingBoxHandle, SelectionOverlayHandle } from "./hooks/canvasHandles";
import type { FocusTarget } from "./engine/server-sync/deskEvents";
import type { ToastStore } from "./engine/toasts";
import type { BoardActivity } from "./engine/workspace";
import type { Drawer, WorkspaceNav } from "./hooks/boardPanels";
import type { TextDraft } from "./hooks/textDraft";
import type { Gesture, StartCardSwipe } from "./hooks/gestureTypes";
import { useBoardChrome } from "./hooks/useBoardChrome";
import { useCameraController } from "./hooks/useCameraController";
import type { CanvasRefs } from "./hooks/canvasGestureOptions";
import { useCanvasGestures } from "./hooks/useCanvasGestures";
import { useCardInsertions } from "./hooks/useCardInsertions";
import { useInspector } from "./hooks/useInspector";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useNoteActions } from "./hooks/useNoteActions";
import { useSectionAnchors } from "./hooks/useSectionAnchors";
import { useSelectionState } from "./hooks/useSelectionState";
import type { ActiveInkOverlayHandle } from "./primitives/ActiveInkOverlay";
import type { Palette } from "../../src/domain/board-values";
import { useBoardState } from "./hooks/useBoardState";
import { resolveDockHint } from "./dockHint";
import { useArrowPrefs } from "./useArrowPrefs";
import { useBoardFocus } from "./useBoardFocus";
import { useBoardInteracting } from "./useBoardInteracting";
import { useBoardLookups } from "./useBoardLookups";
import { useDiveTarget } from "./useDiveTarget";
import { useToolMode } from "./useToolMode";

interface AppProps {
  readonly boardId: string;
  readonly workspacePalette?: Palette | null;
  readonly onPaletteChange?: (palette: Palette) => void;
  readonly onWorkspaceChange?: (activity: BoardActivity | null) => void;
  readonly onReadonlyChange?: (readonly: boolean) => void;
  readonly toasts: ToastStore;
  readonly nav?: WorkspaceNav;
  readonly revealCardId?: string | null;
  readonly onCardRevealed?: () => void;
}

export function App({
  boardId,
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
  const cardSwipeRef = useRef<StartCardSwipe>(null);

  const canvasRefs = useMemo<CanvasRefs>(
    () => ({ rootRef, worldRef, activeInkRef, selectionOverlayRef, laserRef, rigRef, cardSwipeRef }),
    [],
  );
  const hudRefs = useMemo<HudRefs>(() => ({ imageInputRef, zoomTextRef, minimapRef, cardSwipeRef }), []);

  const { tool, setToolState, toolLocked, toolLockedRef, instantUi, setInstantUi, setToolFromPointer, setToolFromKeyboard, afterCreate, setLock } = useToolMode(toasts);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [hoverCardId, setHoverCardId] = useState<string | null>(null);

  const { arrowPrefsRef, rememberArrow } = useArrowPrefs();
  const { interacting, onCameraMovingChange, onGestureInteractingChange } = useBoardInteracting(worldRef);

  const getPresentBoardRef = useRef<() => ReturnType<typeof useBoardState>["board"]>(
    () => ({ cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 }),
  );
  const getPresentBoard = useCallback(() => getPresentBoardRef.current(), []);

  const cameraController = useCameraController({
    boardId,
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

  const { diveId, diveIdRef, setDiveId } = useDiveTarget(board.cards, showToast);

  const sectionAnchors = useSectionAnchors(state);
  const selectionState = useSelectionState({ stateRef, toasts, rememberArrow });
  const noteActions = useNoteActions({
    board,
    stateRef,
    worldRef,
    cameraRef: cameraController.cameraRef,
    selectionState,
    afterCreate,
    showToast,
  });
  const inspector = useInspector(stateRef, selectionState, noteActions.onPicked, tool);
  const cardInsertions = useCardInsertions({
    stateRef,
    worldRef,
    readonlyRef,
    client,
    cameraController,
    selectionState,
    arrowPrefsRef,
    showToast,
  });

  const { engaged, inspectId } = selectionState;

  const { frames, selectedCards, selectedShapes, hoverTargetIndex, targets, orderedCards } = useBoardLookups({
    board,
    sectionAnchors,
    selectionState,
    tool,
  });

  const openImagePicker = useCallback(() => imageInputRef.current?.click(), []);
  const preloadCommandPalette = useCallback(() => void loadCommandPalette(), []);

  const { fitSelection, focusCard, focusCardRef, focusFrame, focusFrameRef } = useBoardFocus({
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
  });

  const chrome = useBoardChrome({
    boardId,
    state,
    stateRef,
    appRef,
    worldRef,
    camera: cameraController,
    selection: selectionState,
    insertions: cardInsertions,
    orderedCards,
    fitSelection,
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
  usePanelPreload(state.loaded);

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
    openCard: setDiveId,
  });

  useKeyboardShortcuts({
    diveId,
    stateRef,
    readonlyRef,
    toolLockedRef,
    gestureRef,
    abortGestureRef: gestures.abortGestureRef,
    fitSelection,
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
    sendReview: noteActions.onSubmitReview,
    preloadCommandPalette,
  });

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
  const dockHint = resolveDockHint(inspectId, inspector.commenting, engaged, gestures.rigActive, tool);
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
        inspector={inspector}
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
        boardId={boardId}
        nav={nav}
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
        onExpandCard={setDiveId}
        onUndo={onUndoBtn}
        onRedo={onRedoBtn}
        onNavigateDive={onNavigateDive}
        onCloseDive={onCloseDive}
        onNotify={showToast}
        onReverted={onReverted}
      />

      <BoardInspector state={state} inspector={inspector} measuring={inspectId !== null} diveId={diveId} onNotify={showToast} />
    </div>
  );
}
