import { lazy, Suspense, useCallback, useMemo, useState, useSyncExternalStore, type ComponentProps, type ReactElement } from "react";
import { zoomLabel } from "../engine/camera";
import { isBoardEmpty } from "../engine/chrome";
import { IMAGE_ACCEPT } from "../hooks/mediaFiles";
import { MOD_KEY } from "../hooks/shortcutLabels";
import { CollapsibleDock } from "./CollapsibleDock";
import { ViewControls } from "./ViewControls";
import { Presence } from "./motion";
import { loadCommandPalette, loadSearchBar, loadSelectionToolbar, loadThemePicker } from "./panelLoaders";
import { BoardDeepDive } from "./BoardDeepDive";
import { BoardBar } from "./BoardBar";
import { BoardDialog } from "./BoardDialog";
import { BoardDrawers } from "./BoardDrawers";
import { AccountDialog } from "./LoginGate";
import { SendReviewButton } from "./SendReviewButton";
import { StatusBadge } from "./StatusBadge";
import type { BoardHudProps } from "./boardHudProps";
import { useIsPhone } from "./useIsPhone";
import type { PdfSelection } from "./PdfDialog";

const ActiveToolbar = lazy(loadSelectionToolbar);
const PdfDialog = lazy(() => import("./PdfDialog").then((mod) => ({ default: mod.PdfDialog })));
const NoteToneBar = lazy(() =>
  import("./NoteTones").then((mod) => ({ default: mod.NoteToneBar })),
);

const LayoutRecovery = lazy(() => import("./LayoutRecovery").then((mod) => ({ default: mod.LayoutRecovery })));
const Minimap = lazy(() => import("./Minimap").then((mod) => ({ default: mod.Minimap })));
const BoardCommandPalette = lazy(loadCommandPalette);
const BoardWelcome = lazy(() =>
  import("./BoardWelcome").then((mod) => ({ default: mod.BoardWelcome })),
);

const SearchBar = lazy(loadSearchBar);
const ThemePicker = lazy(loadThemePicker);
const PhoneMap = lazy(() => import("./PhoneMap").then((mod) => ({ default: mod.PhoneMap })));

const ShortcutsModal = lazy(() =>
  import("./ShortcutsModal").then((mod) => ({ default: mod.ShortcutsModal })),
);

function ConnectionPill({ state, chrome, onNotify }: Pick<BoardHudProps, "state" | "chrome" | "onNotify">) {
  const layout = state.client.layout;
  const recovery = useSyncExternalStore(layout.subscribe, layout.snapshot);
  if (recovery === "account-changed" || (recovery && !state.readonly && state.status !== "denied")) return (
    <Suspense fallback={null}>
      <LayoutRecovery client={state.client} record={recovery} seq={state.board.seq} refresh={state.refresh} notify={onNotify} />
    </Suspense>
  );
  return chrome.notice && (
    <div className="conn-pill" role="status" data-tone={chrome.notice.tone} data-conn-pill="">
      <span className="conn-pill__dot" aria-hidden="true" />
      {chrome.notice.text}
    </div>
  );
}

function buildActiveToolbar(props: ComponentProps<typeof ActiveToolbar>) {
  const { selection: sel, rigging } = props;
  if (!rigging && !sel.editingNote && !sel.selectedNotes.size && !sel.selectedEdge && !sel.selectedFrame) return null;
  return <ActiveToolbar {...props} />;
}

export function BoardHud({
  boardId,
  nav,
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
  onExpandCard,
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
  const isPhone = useIsPhone();
  const menuOpen = popover === "overflow";
  const dialog = popover === "search" || popover === "overflow" ? null : popover;
  const onAsk = useCallback(() => chrome.setPopover("ask"), [chrome.setPopover]);
  const openId = selectedCards.length === 1 && selectedShapes.length === 0 ? selectedCards[0]?.id : undefined;
  const onOpen = useMemo(() => (openId === undefined ? undefined : () => onExpandCard(openId)), [openId, onExpandCard]);
  const welcome =
    loaded &&
    overlay === null &&
    chrome.stageFree &&
    diveId === null &&
    textDraft === null &&
    (tool === "select" || tool === "hand") &&
    isBoardEmpty(board);

  const [pdf, setPdf] = useState<PdfSelection | null>(null);
  const onExportPdf = useCallback(() => {
    const cards = orderedCards.filter(({ card }) => sel.selection.has(card.id)).map(({ card }) => card);
    setPdf({ cards, boardId, palette });
  }, [orderedCards, sel.selection, boardId, palette]);

  const activeToolbar = buildActiveToolbar({
    onExportPdf,
    onOpen,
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
      {nav && <BoardBar boardId={boardId} nav={nav} status={status} />}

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

      <SendReviewButton notes={notes} readonly={readonlyBoard} status={status} />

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

      {pdf && (
        <Suspense fallback={null}>
          <PdfDialog selection={pdf} onClose={() => setPdf(null)} />
        </Suspense>
      )}

      <BoardDialog state={state} selection={sel} insertions={insertions} chrome={chrome} dialog={dialog} />

      <ConnectionPill state={state} chrome={chrome} onNotify={onNotify} />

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
        map={isPhone && (
          <Suspense fallback={null}>
            <PhoneMap board={board} ordered={orderedCards} cam={cam} selection={sel} swipeRef={refs.cardSwipeRef} />
          </Suspense>
        )}
      />

      <Suspense fallback={null}>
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
      </Suspense>

      {!nav && (
        <div className="palette-switcher" data-toolbar-avoid="">
          <Suspense fallback={null}>
            <ThemePicker palette={palette} onPalette={state.choosePalette} />
          </Suspense>
          <span className="dock-rule" aria-hidden="true" />
          <StatusBadge status={status} />
        </div>
      )}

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

      <AccountDialog open={overlay === "account"} onClose={chrome.closeOverlay} />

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
