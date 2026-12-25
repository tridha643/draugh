import { isItemLocked } from "../engine/structure";
import { lazy, Suspense, useCallback, useMemo, type CSSProperties, type ReactElement } from "react";
import { primitiveFrames } from "../engine/agentCanvas";
import { agentCardStates } from "../engine/agentWorking";
import { cameraTransform } from "../engine/camera";
import { mainRevOf } from "../engine/cardOrder";
import type { Reservation } from "../engine/reservations";
import { stackRanks } from "../engine/cardMoves";
import { LARGE_BOARD_CARDS } from "../hooks/cardHydration";
import { NO_HITS, NO_PRIMITIVES } from "../hooks/emptyCollections";
import { ZOOM_FAR } from "../hooks/screenScale";
import type { Card } from "../types";
import { FrameLayer } from "./FrameLayer";
import { FrameShortcut } from "./FrameShortcut";
import { LineageLayer, SelectionOverlay, SnapOverlay } from "./WorldOverlays";
import { NotesLayer } from "./NotesLayer";
import type { CanvasStageProps } from "./canvasStageProps";
import { isSafari, isTouchScreen } from "../engine/device";
import { useBranchHighlight } from "./useBranchHighlight";
import { useCanvasRenderers } from "./useCanvasRenderers";
import { useCardHydration } from "./useCardHydration";
import { useBoardSnapshots } from "./useBoardSnapshots";

export const loadRiggingBox = () =>
  import("./RiggingBox").then((mod) => ({ default: mod.RiggingBox }));

const componentLinks = (cards: readonly Card[], card: Card, active: boolean) => ({
  mainRev: mainRevOf(cards, card),
  instances: active ? cards.filter(({ component }) => component === card.id).length : 0,
});

const RiggingBox = lazy(loadRiggingBox);

const LaserOverlay = lazy(() => import("./LaserOverlay").then((mod) => ({ default: mod.LaserOverlay })));
const AgentWorkingLayer = lazy(() =>
  import("./AgentWorking").then((mod) => ({ default: mod.AgentWorkingLayer })),
);
const ImageCard = lazy(() =>
  import("../primitives/ImageCard").then((mod) => ({ default: mod.ImageCard })),
);
const TraceCard = lazy(() =>
  import("../primitives/TraceCard").then((mod) => ({ default: mod.TraceCard })),
);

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
  const { artifact, ink, draft, loading } = useCanvasRenderers(state, tool);
  const ranks = useMemo(() => stackRanks(board.cards), [board.cards]);
  const agentFrames = useMemo(() => primitiveFrames(primitives), [primitives]);
  const agentStates = useMemo(
    () => agentCardStates(board.cards, board.marks, state.agentWrites, board.ink, board.edges),
    [board.cards, board.marks, state.agentWrites, board.ink, board.edges],
  );
  const { releaseReservation } = state;
  const onRelease = useCallback(async (reservation: Reservation) => {
    if (!(await releaseReservation(reservation))) onNotify("Not released. Another agent may hold it now.");
  }, [onNotify, releaseReservation]);
  const { activeCardId, edgeFocusId, dimOf } = useBranchHighlight({ board, selection, engaged, diveId, hoverCardId, searchMatches, tool });

  const largeBoard = board.cards.length >= LARGE_BOARD_CARDS;
  const snapshots = useBoardSnapshots(board.cards, palette, cam);
  const hydratedIds = useCardHydration(board.cards, snapshots !== undefined, cam, sel, diveId, interacting);

  const liveSnap =
    tool === "arrow" ||
    tool === "line" ||
    gestures.rigActive === "start" ||
    gestures.rigActive === "end" ||
    interacting
      ? gestures.snapHits
      : NO_HITS;

  const renderCard = (card: Card): ReactElement | null => {
    const rank = ranks.get(card.id) ?? 0;
    const isSelected = selection.has(card.id);
    const dimmed = dimOf(card.id);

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
    if (!artifact) return null;
    return (
      <artifact.ArtifactCard
        key={card.id}
        card={card}
        rank={rank}
        selected={isSelected}
        // why: a picture can't scroll, so a lone selected Card goes live for the wheel. A finger drags it instead.
        takesWheel={isSelected && selection.size === 1 && !isTouchScreen()}
        engaged={engaged === card.id}
        inspecting={inspectId === card.id}
        propsRoom={activeCardId === card.id && !readonlyBoard
          ? viewport.w - camera.x - camera.z * (card.frame.x + card.frame.w)
          : undefined}
        {...componentLinks(board.cards, card, activeCardId === card.id)}
        dimmed={dimmed}
        hydrated={hydratedIds.has(card.id)}
        snapshots={snapshots}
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
      inert={loading}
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
        data-safari={isSafari() || undefined}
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
          {agentStates.size + state.reservations.length > 0 && (
            <Suspense fallback={null}>
              <AgentWorkingLayer
                cards={board.cards}
                states={agentStates}
                ranks={ranks}
                frames={board.frames}
                reservations={state.reservations}
                onRelease={readonlyBoard ? undefined : onRelease}
              />
            </Suspense>
          )}
        </div>
        {ink && (
          <ink.InkLayer
            frames={board.frames}
            ink={anchors.anchored.ink}
            marks={board.marks}
            targets={targets}
            cardFrames={frames}
            clippedIds={anchors.anchored.clippedIds}
          />
        )}
        {ink && <ink.AgentInkLayer primitives={primitives} />}
        {draft && <draft.ActiveInkOverlay ref={refs.activeInkRef} />}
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
      <Suspense fallback={null}>
        <LaserOverlay ref={refs.laserRef} />
      </Suspense>
      {!readonlyBoard && !diveId && tool === "select" && (
        <FrameShortcut boardId={client.board} frames={board.frames} targetRef={gestures.shortcutRef} />
      )}
    </div>
  );
}
