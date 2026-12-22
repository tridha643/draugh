import { isItemLocked } from "../engine/structure";
import { lazy, Suspense, useCallback, useMemo, type ReactElement } from "react";
import { edgeGeometry } from "../engine/edgeGeometry";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { zoomLabel } from "../engine/camera";
import type { OrderedCard } from "../engine/cardOrder";
import { isBoardEmpty } from "../engine/chrome";
import { FRAME_LABEL_H, itemsInFrame } from "../engine/canvasFrames";
import { findNote } from "../engine/notes";
import { notePosition, openNoteBoxes, type TargetLookup } from "../engine/noteTargetBounds";
import { noteSizeOf } from "../engine/notePlacement";
import { sharedNoteTone } from "../engine/noteTone";
import { selectionBounds } from "../engine/inkShapeBounds";
import {
  EDGE_TOOLBAR_GAP_PX,
  IMAGE_ACCEPT,
  shortcutLabel,
  MOD_KEY,
  NO_SHAPES,
  worldToScreenBox,
  type Drawer,
  type TextDraft,
} from "../hooks/canvasHelpers";
import { CARD_CHROME_PX } from "../engine/sizing";
import type { BoardChromeController } from "../hooks/useBoardChrome";
import type { CameraController } from "../hooks/useCameraController";
import type { CanvasGesturesController } from "../hooks/useCanvasGestures";
import type { CardInsertionsController } from "../hooks/useCardInsertions";
import type { NoteActionsController } from "../hooks/useNoteActions";
import type { SectionAnchorsController } from "../hooks/useSectionAnchors";
import type { SelectionController } from "../hooks/useSelectionState";
import type { Card, Edge, Frame, InkShape, Mark, Tool } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { useBoardState } from "../useBoardState";
import { CollapsibleDock, PaletteSwitcher, ViewControls } from "./CollapsibleDock";
import type { DialogMode } from "./GenerateDialog";
import { Icon, MorphIcon } from "./icons";
import { Minimap, type MinimapHandle } from "./Minimap";
import { Presence } from "./motion";
import { loadCommandPalette, loadSearchBar, loadSelectionToolbar } from "./panelLoaders";

const NoteToneBar = lazy(() =>
  import("./NoteTones").then((mod) => ({ default: mod.NoteToneBar })),
);

const ActivityDrawer = lazy(() =>
  import("./ActivityDrawer").then((mod) => ({ default: mod.ActivityDrawer })),
);
const BoardCommandPalette = lazy(loadCommandPalette);
const BoardWelcome = lazy(() =>
  import("./BoardWelcome").then((mod) => ({ default: mod.BoardWelcome })),
);
const DeepDiveModal = lazy(() =>
  import("./DeepDiveModal").then((mod) => ({ default: mod.DeepDiveModal })),
);
const GenerateDialog = lazy(() =>
  import("./GenerateDialog").then((mod) => ({ default: mod.GenerateDialog })),
);
const SearchBar = lazy(loadSearchBar);
const SelectionToolbar = lazy(loadSelectionToolbar);
const ShortcutsModal = lazy(() =>
  import("./ShortcutsModal").then((mod) => ({ default: mod.ShortcutsModal })),
);
const TraceTimeline = lazy(() =>
  import("./TraceTimeline").then((mod) => ({ default: mod.TraceTimeline })),
);

export interface HudRefs {
  readonly imageInputRef: React.RefObject<HTMLInputElement | null>;
  readonly zoomTextRef: React.RefObject<HTMLButtonElement | null>;
  readonly minimapRef: React.RefObject<MinimapHandle | null>;
}

export interface BoardHudProps {
  readonly state: ReturnType<typeof useBoardState>;
  readonly camera: CameraController;
  readonly selection: SelectionController;
  readonly anchors: SectionAnchorsController;
  readonly notes: NoteActionsController;
  readonly insertions: CardInsertionsController;
  readonly gestures: CanvasGesturesController;
  readonly chrome: BoardChromeController;
  readonly refs: HudRefs;
  readonly tool: Tool;
  readonly toolLocked: boolean;
  readonly instantUi: boolean;
  readonly interacting: boolean;
  readonly dockHint: string | null;
  readonly drawer: Drawer | null;
  readonly diveId: string | null;
  readonly textDraft: TextDraft | null;
  readonly rigging: boolean;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
  readonly orderedCards: readonly OrderedCard[];
  readonly onTool: (tool: Tool) => void;
  readonly onFocusCard: (cardId: string) => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onNavigateDive: (cardId: string) => void;
  readonly onCloseDive: () => void;
  readonly onNotify: (text: string) => void;
  readonly onReverted: () => void;
}

export function BoardHud({
  state,
  camera: cam,
  selection: sel,
  anchors,
  notes,
  insertions,
  gestures,
  chrome,
  refs,
  tool,
  toolLocked,
  instantUi,
  interacting,
  dockHint,
  drawer,
  diveId,
  textDraft,
  rigging,
  selectedCards,
  selectedShapes,
  frames,
  targets,
  orderedCards,
  onTool,
  onFocusCard,
  onUndo,
  onRedo,
  onNavigateDive,
  onCloseDive,
  onNotify,
  onReverted,
}: BoardHudProps): ReactElement {
  const { board, loaded, readonly: readonlyBoard, palette, status } = state;
  const { camera, viewport } = cam;
  const { popover, overlay, searchQuery, searchMatches, searchOpen } = chrome;
  const menuOpen = popover === "overflow";
  const dialog = popover === "search" || popover === "overflow" ? null : popover;
  const onAsk = useCallback(() => chrome.setPopover("ask"), [chrome.setPopover]);
  const welcome =
    loaded &&
    overlay === null &&
    chrome.stageFree &&
    diveId === null &&
    textDraft === null &&
    (tool === "select" || tool === "hand") &&
    isBoardEmpty(board);

  const activeToolbar = buildActiveToolbar({
    onAsk,
    board,
    camera,
    viewport,
    tool,
    rigging,
    interacting,
    rigActive: gestures.rigActive,
    selectedCards,
    selectedShapes,
    selection: sel,
    notes,
    frames,
    targets,
  });

  return (
    <>
      <div className="rig-tb-host" hidden={readonlyBoard}>
        <Suspense fallback={null}>{activeToolbar}</Suspense>
      </div>

      <input
        ref={refs.imageInputRef}
        className="visually-hidden"
        type="file"
        accept={IMAGE_ACCEPT}
        tabIndex={-1}
        aria-hidden="true"
        data-image-input=""
        onChange={insertions.onImageInputChange}
      />

      {tool === "note" && chrome.stageFree && (
        <Suspense fallback={null}>
          <NoteToneBar tone={notes.noteTone} onTone={notes.onNoteBarTone} />
        </Suspense>
      )}

      {!readonlyBoard && <SendReviewButton notes={notes} />}

      <BoardDrawers state={state} chrome={chrome} drawer={drawer} onFocusCard={onFocusCard} />

      {!readonlyBoard && (
        <CollapsibleDock
          tool={tool}
          onTool={onTool}
          locked={toolLocked}
          onToggleLock={chrome.toggleLock}
          onAction={chrome.onAction}
          instant={instantUi}
          hint={chrome.stageFree ? dockHint : null}
          menuOpen={menuOpen}
          onMenuOpenChange={chrome.onMenuOpenChange}
        />
      )}

      <BoardDialog state={state} selection={sel} insertions={insertions} chrome={chrome} dialog={dialog} />

      {chrome.notice && (
        <div className="conn-pill" role="status" data-tone={chrome.notice.tone} data-conn-pill="">
          <span className="conn-pill__dot" aria-hidden="true" />
          {chrome.notice.text}
        </div>
      )}

      {!loaded && <div className="board-loading" role="status" aria-label="Loading board" />}

      {welcome && (
        <Suspense fallback={null}>
          <BoardWelcome readonly={readonlyBoard} mod={MOD_KEY} onAction={chrome.onWelcome} />
        </Suspense>
      )}

      <ViewControls
        zoom={zoomLabel(camera)}
        zoomRef={refs.zoomTextRef}
        instant={instantUi}
        onZoomIn={cam.onZoomIn}
        onZoomOut={cam.onZoomOut}
        onZoomReset={cam.onZoomReset}
        onFit={cam.fit}
        onUndo={onUndo}
        onRedo={onRedo}
        canUndo={state.canUndo}
        canRedo={state.canRedo}
      />

      <Minimap
        ref={refs.minimapRef}
        cards={board.cards}
        frames={board.frames}
        ink={anchors.anchored.ink}
        marks={board.marks}
        targets={targets}
        selection={sel.selection}
        camera={camera}
        viewport={viewport}
        onCamera={cam.onMinimapCamera}
        onGlide={cam.glideCamera}
        onWheel={cam.onMinimapWheel}
      />

      <PaletteSwitcher palette={palette} onPalette={state.choosePalette} status={status} />

      {searchOpen && (
        <Suspense fallback={null}>
          <SearchBar
            query={searchQuery}
            matchCount={searchMatches ? searchMatches.size : board.cards.length}
            totalCount={board.cards.length}
            onChange={chrome.onSearchChange}
            onSubmit={chrome.onSearchSubmit}
            onClose={chrome.onSearchClose}
          />
        </Suspense>
      )}

      {chrome.commandContext && (
        <Suspense fallback={null}>
          <BoardCommandPalette context={chrome.commandContext} onClose={chrome.closeOverlay} />
        </Suspense>
      )}

      <Suspense fallback={null}>
        <Presence show={overlay === "shortcuts"}>
          {(leaving) => <ShortcutsModal onClose={chrome.closeOverlay} leaving={leaving} />}
        </Presence>
      </Suspense>

      <BoardDeepDive
        state={state}
        anchors={anchors}
        notes={notes}
        diveId={diveId}
        orderedCards={orderedCards}
        onNavigateDive={onNavigateDive}
        onCloseDive={onCloseDive}
        onNotify={onNotify}
        onReverted={onReverted}
      />
    </>
  );
}

function BoardDialog({
  state,
  selection: sel,
  insertions,
  chrome,
  dialog,
}: Pick<BoardHudProps, "state" | "selection" | "insertions" | "chrome"> & { readonly dialog: DialogMode | null }): ReactElement | null {
  const { board, readonly: readonlyBoard } = state;
  const references = useMemo(() => {
    if (dialog !== "moodboard" && dialog !== "ask") return [];
    const frame = board.frames.find((f) => f.id === sel.selectedFrame);
    const ids = frame ? new Set(itemsInFrame(board, frame).cards) : sel.selection;
    return board.cards.filter((card) => ids.has(card.id) && !card.x?.pending);
  }, [board, dialog, sel.selectedFrame, sel.selection]);
  if (!dialog || readonlyBoard) return null;
  return (
    <Suspense fallback={null}>
      <GenerateDialog
        key={dialog}
        mode={dialog}
        onClose={chrome.closeDialog}
        onPlace={insertions.placeDiagram}
        onMermaidCard={insertions.placeMermaidCard}
        onSend={insertions.onDialogSend}
        references={references}
        onRequest={insertions.sendSelectionRequest}
        onEmbed={insertions.onDialogEmbed}
      />
    </Suspense>
  );
}

type BoardDeepDiveProps = Pick<
  BoardHudProps,
  "state" | "anchors" | "notes" | "diveId" | "orderedCards" | "onNavigateDive" | "onCloseDive" | "onNotify" | "onReverted"
>;

function BoardDeepDive({
  state,
  anchors,
  notes,
  diveId,
  orderedCards,
  onNavigateDive,
  onCloseDive,
  onNotify,
  onReverted,
}: BoardDeepDiveProps): ReactElement | null {
  const { board, client, palette } = state;
  const openMarksByCard = useMemo(() => {
    const counts = new Map<string, number>();
    for (const mark of board.marks) {
      if (mark.status !== "open" || !mark.cardId) continue;
      counts.set(mark.cardId, (counts.get(mark.cardId) ?? 0) + 1);
    }
    return counts;
  }, [board.marks]);
  const diveCard = useMemo(
    () => (diveId ? board.cards.find((card) => card.id === diveId) : undefined),
    [board.cards, diveId],
  );
  if (!diveCard) return null;
  return (
    <Suspense fallback={null}>
      <DeepDiveModal
        card={diveCard}
        ordered={orderedCards}
        openMarks={openMarksByCard}
        anchoredInk={board.ink}
        anchorLayout={anchors.anchorLayouts.get(diveCard.id)}
        palette={palette}
        client={client}
        onNavigate={onNavigateDive}
        onClose={onCloseDive}
        onStroke={anchors.onDiveStroke}
        onStrokeAnchor={anchors.onDiveStrokeAnchor}
        onUndoStroke={anchors.onDiveUndoStroke}
        onMark={anchors.onDiveMark}
        onPrompt={notes.onCardPrompt}
        onNotify={onNotify}
        onReverted={onReverted}
      />
    </Suspense>
  );
}

function SendReviewButton({ notes }: { readonly notes: NoteActionsController }): ReactElement {
  const unsubmittedCount = notes.unsubmittedMarks.length;
  return (
    <>
      {unsubmittedCount === 0 && notes.reviewStatus && (
        <output className="send-agent-btn review-status" aria-live="polite">{notes.reviewStatus}</output>
      )}
      {unsubmittedCount > 0 && (
        <button
          type="button"
          className="send-agent-btn"
          data-send-agent=""
          data-sending={notes.sendingReview || undefined}
          disabled={notes.sendingReview}
          aria-busy={notes.sendingReview}
          title="Send open review notes to subscribed agents (Claude Channels, Codex, Grok Bot)"
          aria-label={`Send ${unsubmittedCount} ${unsubmittedCount === 1 ? "note" : "notes"} to agent`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => void notes.onSubmitReview()}
        >
          <MorphIcon
            name={notes.sendingReview ? "spinner" : "send"}
            names={["send", "spinner"]}
            size={14}
          />
          <span>{notes.sendingReview ? "Sending…" : "Send to agent"}</span>
          <span className="send-agent-btn__count">{unsubmittedCount}</span>
        </button>
      )}
    </>
  );
}

function BoardDrawers({ state, chrome, drawer, onFocusCard }: Pick<BoardHudProps, "state" | "chrome" | "drawer" | "onFocusCard">): ReactElement {
  const { board, client, readonly: readonlyBoard, traceRev } = state;
  const activityOpen = drawer === "activity";
  const timelineOpen = drawer === "timeline";
  const cardIdSet = useMemo(() => new Set(board.cards.map((card) => card.id)), [board.cards]);
  return (
    <>
      <button
        type="button"
        hidden={readonlyBoard}
        className="activity-toggle"
        data-activity-toggle=""
        title={`Activity (${shortcutLabel("⌘⇧H")})`}
        aria-label="Activity"
        aria-expanded={activityOpen}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => chrome.onToggleDrawer("activity")}
      >
        <Icon name="history" size={16} />
      </button>

      {!readonlyBoard && (
        <button
          type="button"
          className="activity-toggle timeline-toggle"
          data-timeline-toggle=""
          title="Agent timeline"
          aria-label="Agent timeline"
          aria-expanded={timelineOpen}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => chrome.onToggleDrawer("timeline")}
        >
          <Icon name="timeline" size={16} />
        </button>
      )}

      <Suspense fallback={null}>
        <Presence show={timelineOpen && !readonlyBoard}>
          {(leaving) => (
            <TraceTimeline
              client={client}
              rev={traceRev}
              cardIds={cardIdSet}
              onFocusCard={onFocusCard}
              onClose={chrome.closeTimeline}
              leaving={leaving}
            />
          )}
        </Presence>
        <Presence show={activityOpen && !readonlyBoard}>
          {(leaving) => (
            <ActivityDrawer
              client={client}
              seq={board.seq}
              revision={state.present()}
              onClose={chrome.closeActivity}
              onRestore={chrome.onRestoreSnapshot}
              leaving={leaving}
            />
          )}
        </Presence>
      </Suspense>
    </>
  );
}

interface ActiveToolbarInput {
  readonly onAsk: () => void;
  readonly board: ReturnType<typeof useBoardState>["board"];
  readonly camera: CameraController["camera"];
  readonly viewport: CameraController["viewport"];
  readonly tool: Tool;
  readonly rigging: boolean;
  readonly interacting: boolean;
  readonly rigActive: CanvasGesturesController["rigActive"];
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly selection: SelectionController;
  readonly notes: NoteActionsController;
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
}

export function buildActiveToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, selection: sel } = input;
  const editingMark: Mark | undefined =
    sel.editingNote === null ? undefined : findNote(board.marks, sel.editingNote);
  return (
    (editingMark ? null : rigToolbar(input)) ??
    noteToolbar(input, editingMark) ??
    notesToolbar(input) ??
    edgeToolbar(input) ??
    frameToolbar(input)
  );
}

const onlyNotesSelected = (sel: SelectionController): boolean =>
  sel.selection.size === 0 && sel.inkSelection.size === 0;

const loneNoteKey = (sel: SelectionController): string | undefined =>
  onlyNotesSelected(sel) && sel.selectedNotes.size === 1 ? [...sel.selectedNotes][0] : undefined;

const isOneGroup = (shapes: readonly InkShape[]): boolean =>
  !!shapes[0]?.groupId && shapes.every((s) => s.groupId === shapes[0]?.groupId);

function rigToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, rigging, interacting, rigActive, selectedCards, selectedShapes, selection: sel } = input;
  const rigBounds = rigging ? selectionBounds(selectedCards, selectedShapes) : null;
  if (!rigBounds) return null;
  const inkOnly = selectedShapes.length > 0 && !selectedCards.length;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox(rigBounds, camera)}
      viewport={viewport}
      interacting={interacting || rigActive !== null}
      cardCount={selectedCards.length}
      onAsk={selectedCards.length ? input.onAsk : undefined}
      chromePx={selectedCards.length > 0 ? CARD_CHROME_PX * camera.z : 0}
      shapes={selectedShapes}
      onStructure={inkOnly ? sel.onStructure : undefined}
      locked={selectedShapes.some((s) => isItemLocked(board.frames, s))}
      grouped={isOneGroup(selectedShapes)}
      onStyle={sel.onStyle}
      onAlign={sel.onAlign}
      onDistribute={sel.onDistribute}
      onReorder={sel.onReorder}
      onDuplicate={sel.duplicateSelection}
      onDelete={sel.deleteSelection}
      onRouting={sel.onRouting}
      onArrowStyle={sel.onArrowStyle}
    />
  );
}

function pickNote(input: ActiveToolbarInput, editingMark: Mark | undefined): { readonly note: Mark; readonly at: Point; readonly actions: boolean } | null {
  const { board, tool, selection: sel, targets } = input;
  const loneNote = loneNoteKey(sel);
  const noteCandidate =
    editingMark ??
    (tool === "select" && loneNote !== undefined ? findNote(board.marks, loneNote) : undefined);
  if (!noteCandidate?.note || noteCandidate.status === "resolved") return null;
  const at = notePosition(noteCandidate, targets);
  if (!at) return null;
  return { note: noteCandidate, at, actions: editingMark === undefined || loneNote === sel.editingNote };
}

function noteToolbar(input: ActiveToolbarInput, editingMark: Mark | undefined): ReactElement | null {
  const picked = pickNote(input, editingMark);
  if (!picked) return null;
  const { note: noteSel, at: noteAt, actions: noteActions } = picked;
  const { camera, viewport, interacting, selection: sel, notes } = input;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox({ ...noteAt, ...noteSizeOf(noteSel.note) }, camera)}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      note={{ tone: noteSel.note?.tone ?? "default" }}
      onNoteTone={notes.onNoteTonePick}
      onResolve={noteActions ? notes.onResolveSelectedNote : undefined}
      onDelete={noteActions ? sel.deleteSelection : undefined}
    />
  );
}

function notesToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, tool, interacting, selection: sel, notes, targets } = input;
  if (tool !== "select" || !onlyNotesSelected(sel) || sel.selectedNotes.size <= 1) return null;
  const notesBounds = unionBoundsOrNull(
    openNoteBoxes(board.marks, targets).flatMap((note) =>
      sel.selectedNotes.has(note.key) ? [note.box] : [],
    ),
  );
  if (!notesBounds) return null;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox(notesBounds, camera)}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      note={{ tone: sharedNoteTone(board.marks, sel.selectedNotes) }}
      onNoteTone={notes.onNoteTonePick}
      onDelete={sel.deleteSelection}
    />
  );
}

function edgeToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, tool, interacting, selection: sel, frames } = input;
  const edgeSel: Edge | undefined =
    sel.selectedEdge === null
      ? undefined
      : board.edges.find((edge) => edge.id === sel.selectedEdge);
  const edgeFrom = edgeSel && frames.get(edgeSel.from);
  const edgeTo = edgeSel && frames.get(edgeSel.to);
  if (tool !== "select" || !edgeSel || !edgeFrom || !edgeTo) return null;
  const mid = edgeGeometry(edgeFrom, edgeTo, edgeSel).mid;
  const edgeAnchor: Bounds = {
    x: mid.x * camera.z + camera.x - EDGE_TOOLBAR_GAP_PX,
    y: mid.y * camera.z + camera.y - EDGE_TOOLBAR_GAP_PX,
    w: EDGE_TOOLBAR_GAP_PX * 2,
    h: EDGE_TOOLBAR_GAP_PX * 2,
  };
  return (
    <SelectionToolbar
      anchor={edgeAnchor}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      edge={edgeSel}
      onEdgeLook={sel.onEdgeLook}
      onDelete={sel.deleteSelection}
    />
  );
}

function frameToolbar(input: ActiveToolbarInput): ReactElement | null {
  const { board, camera, viewport, tool, interacting, selection: sel } = input;
  const frameSel =
    tool === "select" && sel.selectedFrame !== null
      ? board.frames.find((frame) => frame.id === sel.selectedFrame)
      : undefined;
  if (!frameSel) return null;
  return (
    <SelectionToolbar
      anchor={worldToScreenBox(
        {
          x: frameSel.x,
          y: frameSel.y - FRAME_LABEL_H,
          w: frameSel.w,
          h: frameSel.h + FRAME_LABEL_H,
        },
        camera,
      )}
      viewport={viewport}
      interacting={interacting}
      cardCount={0}
      shapes={NO_SHAPES}
      frame
      onAsk={input.onAsk}
      onStructure={sel.onStructure}
      locked={isItemLocked(board.frames, frameSel)}
      clip={frameSel.clip !== false}
      onDelete={sel.deleteSelection}
    />
  );
}
