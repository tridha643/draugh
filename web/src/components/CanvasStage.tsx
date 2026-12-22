import { isItemLocked } from "../engine/structure";
import { lazy, Suspense, useLayoutEffect, useMemo, useReducer, useRef, type CSSProperties, type ReactElement } from "react";
import { primitiveFrames } from "../engine/agentCanvas";
import { agentCardStates } from "../engine/agentWorking";
import { cameraTransform, screenToWorld } from "../engine/camera";
import { branchCardIds } from "../engine/cardOrder";
import { normalizeRect } from "../engine/planeGeometry";
import { stackRanks } from "../engine/cardMoves";
import { noteKey } from "../engine/notes";
import { notePosition, type TargetLookup } from "../engine/noteTargetBounds";
import { noteSendState } from "../engine/sentNotes";
import {
  LARGE_BOARD_CARDS,
  nextHydrationBatch,
  NO_HITS,
  NO_PRIMITIVES,
  ZOOM_FAR,
  type TextDraft,
} from "../hooks/canvasHelpers";
import type { CameraController } from "../hooks/useCameraController";
import type { CanvasGesturesController, CanvasRefs } from "../hooks/useCanvasGestures";
import type { CardInsertionsController } from "../hooks/useCardInsertions";
import type { NoteActionsController } from "../hooks/useNoteActions";
import type { SectionAnchorsController } from "../hooks/useSectionAnchors";
import type { SelectionController } from "../hooks/useSelectionState";
import { ArtifactCard } from "../primitives/ArtifactCard";
import { ActiveInkOverlay, AgentInkLayer, InkLayer } from "../primitives/InkLayer";
import { MarkNote } from "../primitives/MarkNote";
import type { Card, Frame, InkShape, Tool } from "../types";
import type { useBoardState } from "../useBoardState";
import { FrameLayer } from "./FrameLayer";
import { FrameShortcut } from "./FrameShortcut";
import { LaserOverlay } from "./LaserOverlay";
import { LineageLayer, SelectionOverlay, SnapOverlay } from "./WorldOverlays";

export const loadRiggingBox = () =>
  import("./RiggingBox").then((mod) => ({ default: mod.RiggingBox }));

const RiggingBox = lazy(loadRiggingBox);
const TextDraftInput = lazy(() =>
  import("./TextDraftInput").then((mod) => ({ default: mod.TextDraftInput })),
);

const AgentWorkingLayer = lazy(() =>
  import("./AgentWorking").then((mod) => ({ default: mod.AgentWorkingLayer })),
);
const ImageCard = lazy(() =>
  import("../primitives/ImageCard").then((mod) => ({ default: mod.ImageCard })),
);
const TraceCard = lazy(() =>
  import("../primitives/TraceCard").then((mod) => ({ default: mod.TraceCard })),
);
const XPostCard = lazy(() =>
  import("../primitives/XPostCard").then((mod) => ({ default: mod.XPostCard })),
);

function NotesLayer({
  state,
  selection: sel,
  notes,
  gestures,
  targets,
  textDraft,
  z,
}: Pick<CanvasStageProps, "state" | "selection" | "notes" | "gestures" | "targets" | "textDraft"> & { readonly z: number }): ReactElement {
  const { board, readonly: readonlyBoard, sentTexts } = state;
  const noteItems = useMemo(
    () =>
      board.marks.flatMap((mark) => {
        const position = notePosition(mark, targets);
        return position ? [{ mark, at: position }] : [];
      }),
    [board.marks, targets],
  );
  return (
    <div className="notes-layer">
      {noteItems.map(({ mark, at }) => (
        <MarkNote
          key={mark.clientKey ?? mark.id}
          mark={mark}
          at={at}
          autoFocus={sel.focusMark === mark.id}
          selected={sel.selectedNotes.has(noteKey(mark))}
          sendState={noteSendState(mark, sentTexts.get(mark.id))}
          onInput={notes.onNoteInput}
          onCommit={notes.onNoteCommit}
          onEditing={notes.onNoteEditing}
          onResolve={notes.onResolve}
          onCopyForAgent={notes.onCopyForAgent}
          onSend={readonlyBoard ? undefined : notes.onSendMark}
          onHeadPointerDown={gestures.onNoteHead}
          onResizePointerDown={gestures.onNoteResize}
        />
      ))}
      {textDraft && (
        <Suspense fallback={null}>
          <TextDraftInput
            key={textDraft.key}
            at={textDraft}
            z={z}
            onDone={gestures.onTextDone}
          />
        </Suspense>
      )}
    </div>
  );
}

function useCardHydration(cards: readonly Card[], { camera, viewport }: CameraController, { selection, engaged, inspectId }: SelectionController, diveId: string | null): ReadonlySet<string> {
  const mounted = useRef<ReadonlySet<string>>(new Set());
  const [batch, nextBatch] = useReducer((n: number) => n + 1, 0);
  const hydration = useMemo(() => {
    const view = normalizeRect(screenToWorld(camera, { x: 0, y: 0 }), screenToWorld(camera, { x: viewport.w, y: viewport.h }));
    const focused = new Set(selection);
    for (const id of [diveId, engaged, inspectId]) if (id) focused.add(id);
    return nextHydrationBatch(cards, mounted.current, view, focused);
  }, [cards, camera, viewport, diveId, engaged, inspectId, selection, batch]);

  useLayoutEffect(() => {
    mounted.current = hydration.ids;
    if (!hydration.more) return;
    const handle = requestAnimationFrame(nextBatch);
    return () => cancelAnimationFrame(handle);
  }, [hydration]);

  return hydration.ids;
}

const hasVisibleTree = (board: CanvasStageProps["state"]["board"], tool: Tool): boolean =>
  (tool === "select" || tool === "hand") && board.cards.length >= 2 && board.edges.length > 0;

const soleSelectedCard = (selection: ReadonlySet<string>): string | null => (selection.size === 1 ? ([...selection][0] ?? null) : null);

function useBranchHighlight({
  board,
  selection,
  engaged,
  diveId,
  hoverCardId,
  searchMatches,
  tool,
}: Pick<CanvasStageProps, "diveId" | "hoverCardId" | "searchMatches" | "tool"> &
  Pick<SelectionController, "selection" | "engaged"> & { readonly board: CanvasStageProps["state"]["board"] }) {
  const activeCardId = diveId ?? engaged ?? soleSelectedCard(selection);
  const canHighlightTree = searchMatches === null && hasVisibleTree(board, tool);
  const edgeFocusId = canHighlightTree ? (activeCardId ?? hoverCardId) : null;
  const branchFocusId = canHighlightTree ? activeCardId : null;
  const activeBranch = useMemo(
    () => (branchFocusId ? branchCardIds(board.cards, board.edges, branchFocusId) : null),
    [board.cards, board.edges, branchFocusId],
  );

  const dimOf = (cardId: string): "search" | "branch" | undefined => {
    if (searchMatches !== null) return searchMatches.has(cardId) ? undefined : "search";
    if (activeBranch !== null) return activeBranch.has(cardId) ? undefined : "branch";
    return undefined;
  };

  return { activeCardId, edgeFocusId, dimOf };
}

export interface CanvasStageProps {
  readonly state: ReturnType<typeof useBoardState>;
  readonly refs: CanvasRefs;
  readonly camera: CameraController;
  readonly selection: SelectionController;
  readonly anchors: SectionAnchorsController;
  readonly notes: NoteActionsController;
  readonly insertions: CardInsertionsController;
  readonly gestures: CanvasGesturesController;
  readonly tool: Tool;
  readonly spaceHeld: boolean;
  readonly diveId: string | null;
  readonly hoverCardId: string | null;
  readonly interacting: boolean;
  readonly searchMatches: ReadonlySet<string> | null;
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly textDraft: TextDraft | null;
  readonly rigging: boolean;
  readonly onExpandCard: (cardId: string) => void;
  readonly onNotify: (text: string) => void;
  readonly onContentHeight: (cardId: string, height: number) => void;
}

export function CanvasStage({
  state,
  refs,
  camera: cam,
  selection: sel,
  anchors,
  notes,
  insertions,
  gestures,
  tool,
  spaceHeld,
  diveId,
  hoverCardId,
  interacting,
  searchMatches,
  frames,
  targets,
  selectedCards,
  selectedShapes,
  textDraft,
  rigging,
  onExpandCard,
  onNotify,
  onContentHeight,
}: CanvasStageProps): ReactElement {
  const { board, client, palette, readonly: readonlyBoard } = state;
  const { camera, viewport, liveZoom } = cam;
  const { selection, engaged, inspectId } = sel;

  const primitives = board.primitives ?? NO_PRIMITIVES;
  const ranks = useMemo(() => stackRanks(board.cards), [board.cards]);
  const agentFrames = useMemo(() => primitiveFrames(primitives), [primitives]);
  const agentStates = useMemo(
    () => agentCardStates(board.cards, board.marks, state.agentWrites, board.ink, board.edges),
    [board.cards, board.marks, state.agentWrites, board.ink, board.edges],
  );
  const { activeCardId, edgeFocusId, dimOf } = useBranchHighlight({ board, selection, engaged, diveId, hoverCardId, searchMatches, tool });

  const largeBoard = board.cards.length >= LARGE_BOARD_CARDS;
  const hydratedIds = useCardHydration(board.cards, cam, sel, diveId);

  const liveSnap =
    tool === "arrow" ||
    tool === "line" ||
    gestures.rigActive === "start" ||
    gestures.rigActive === "end" ||
    interacting
      ? gestures.snapHits
      : NO_HITS;

  const renderCard = (card: Card): ReactElement => {
    const rank = ranks.get(card.id) ?? 0;
    const isSelected = selection.has(card.id);
    const dimmed = dimOf(card.id);

    if (card.kind === "x-post") {
      return (
        <Suspense key={card.id} fallback={null}>
          <XPostCard
            card={card}
            rank={rank}
            selected={isSelected}
            dimmed={dimmed}
            onExpand={onExpandCard}
            onContentHeight={onContentHeight}
          />
        </Suspense>
      );
    }
    if (card.kind === "image") {
      return (
        <Suspense key={card.id} fallback={null}>
          <ImageCard card={card} rank={rank} selected={isSelected} dimmed={dimmed} />
        </Suspense>
      );
    }
    if (card.kind === "trace") {
      return (
        <Suspense key={card.id} fallback={null}>
          <TraceCard
            card={card}
            rank={rank}
            selected={isSelected}
            dimmed={dimmed}
            onExpand={onExpandCard}
            onContentHeight={onContentHeight}
          />
        </Suspense>
      );
    }
    return (
      <ArtifactCard
        key={card.id}
        card={card}
        rank={rank}
        selected={isSelected}
        engaged={engaged === card.id}
        inspecting={inspectId === card.id}
        propsRoom={activeCardId === card.id && !readonlyBoard
          ? viewport.w - camera.x - camera.z * (card.frame.x + card.frame.w)
          : undefined}
        dimmed={dimmed}
        hydrated={hydratedIds.has(card.id)}
        client={client}
        onExpand={onExpandCard}
        onInspect={sel.setInspectId}
        onPicked={notes.onPicked}
        onApplied={state.refresh}
        onFork={insertions.onFork}
        onEscape={sel.onCardEscape}
        onPrompt={notes.onCardPrompt}
        onNotify={onNotify}
        onContentHeight={onContentHeight}
        onAnchorLayout={anchors.onAnchorLayout}
      />
    );
  };

  return (
    <div
      ref={refs.rootRef}
      className="canvas"
      data-tool={spaceHeld ? "hand" : tool}
      data-space-pan={spaceHeld ? "true" : undefined}
      onPointerDown={gestures.onPointerDown}
      onPointerMove={gestures.onPointerMove}
      onPointerUp={(event) => gestures.onPointerUp(event, onNotify)}
      onPointerCancel={gestures.onPointerCancel}
      onContextMenu={gestures.onContextMenu}
      onDragOver={insertions.onDragOver}
      onDrop={insertions.onDrop}
    >
      <div
        ref={refs.worldRef}
        className="world"
        style={{ transform: cameraTransform(camera), "--z": camera.z } as CSSProperties}
      >
        <FrameLayer
          frames={board.frames}
          selected={sel.selectedFrame}
          editing={sel.editingFrame}
          z={camera.z}
          onRename={sel.onRenameFrame}
          onDelete={sel.onDeleteFrame}
        />
        <FrameLayer
          frames={agentFrames}
          selected={sel.selectedFrame}
          editing={null}
          z={camera.z}
          onRename={sel.onRenameFrame}
          agent
        />
        <LineageLayer
          cards={board.cards}
          edges={board.edges}
          z={camera.z}
          selectedId={sel.selectedEdge}
          focusCardId={edgeFocusId}
        />
        <div
          className="cards-layer"
          data-zoom-far={camera.z < ZOOM_FAR || undefined}
          data-large-board={largeBoard || undefined}
        >
          {board.cards.map(renderCard)}
          {agentStates.size > 0 && (
            <Suspense fallback={null}>
              <AgentWorkingLayer
                cards={board.cards}
                states={agentStates}
                ranks={ranks}
                palette={palette}
              />
            </Suspense>
          )}
        </div>
        <InkLayer
          frames={board.frames}
          ink={anchors.anchored.ink}
          marks={board.marks}
          targets={targets}
          cardFrames={frames}
          clippedIds={anchors.anchored.clippedIds}
        />
        <AgentInkLayer primitives={primitives} />
        <ActiveInkOverlay ref={refs.activeInkRef} />
        <NotesLayer state={state} selection={sel} notes={notes} gestures={gestures} targets={targets} textDraft={textDraft} z={camera.z} />
        <SelectionOverlay ref={refs.selectionOverlayRef} zoom={liveZoom} />
        <SnapOverlay hits={liveSnap} zoom={liveZoom} />
        <div className="rig-wrap">
          {rigging && !selectedShapes.some((s) => isItemLocked(board.frames, s)) && (
            <Suspense fallback={null}>
              <RiggingBox
                ref={refs.rigRef}
                cards={selectedCards}
                shapes={selectedShapes}
                zoom={liveZoom}
                onHandlePointerDown={gestures.onRigHandle}
              />
            </Suspense>
          )}
        </div>
      </div>
      <LaserOverlay ref={refs.laserRef} />
      {!readonlyBoard && !diveId && tool === "select" && (
        <FrameShortcut boardId={client.board} frames={board.frames} targetRef={gestures.shortcutRef} />
      )}
    </div>
  );
}
