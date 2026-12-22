import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WelcomeAction } from "../components/BoardWelcome";
import type { BoardSnapshot } from "../engine/activity";
import { floatCanvas } from "../engine/floatingCanvas";
import { DRAWER_MAX_PX } from "../engine/workspace";
import { filterCardIds } from "../engine/cardOrder";
import { stageCramped, type ConnectionNotice } from "../engine/chrome";
import type { CommandAction, CommandContext } from "../engine/commands";
import type { OverflowAction } from "../engine/dockPins";
import type { OverlayModal, Popover } from "./boardPanels";
import { PALETTES } from "../../../src/domain/board-values";
import type { UseBoardChromeOptions } from "./boardChromeOptions";
import { useBottomRowStack } from "./useBottomRowStack";
import { useTldrFile } from "./useTldrFile";
import { useCommandContext } from "./useCommandContext";
import { useConnectionNotice } from "./useConnectionNotice";
import { usePanelPreload } from "./usePanelPreload";
import { useSearchActions, type SearchActions } from "./useSearchActions";
import { useTidyTree } from "./useTidyTree";
import { usePanelToggles, type PanelToggles } from "./usePanelToggles";

export interface BoardChromeController extends PanelToggles, SearchActions {
  readonly stacked: boolean;
  readonly stageFree: boolean;
  readonly popover: Popover | null;
  readonly setPopover: React.Dispatch<React.SetStateAction<Popover | null>>;
  readonly overlay: OverlayModal | null;
  readonly setOverlay: React.Dispatch<React.SetStateAction<OverlayModal | null>>;
  readonly searchQuery: string;
  readonly setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  readonly searchOpen: boolean;
  readonly searchMatches: ReadonlySet<string> | null;
  readonly notice: ConnectionNotice | null;
  readonly commandContext: CommandContext | null;
  readonly tidyTreeRef: React.RefObject<() => void>;
  readonly onAction: (action: OverflowAction) => void;
  readonly toggleLock: () => void;
  readonly onRestoreSnapshot: (snapshot: BoardSnapshot) => Promise<void>;
  readonly onWelcome: (action: WelcomeAction) => void;
}

export function useBoardChrome(options: UseBoardChromeOptions): BoardChromeController {
  const {
    boardId,
    sidebarOpen,
    state,
    stateRef,
    appRef,
    camera,
    selection,
    insertions,
    focusCard,
    focusFrame,
    showToast,
    nav,
    openImagePicker,
    setToolFromPointer,
    setInstantUi,
    drawer,
    setDrawer,
    toolLockedRef,
    setLock,
  } = options;

  const [popover, setPopover] = useState<Popover | null>(null);
  const [overlay, setOverlay] = useState<OverlayModal | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const searchOpen = popover === "search";
  const searchMatches = useMemo(
    () => (searchOpen ? filterCardIds(state.board.cards, searchQuery) : null),
    [state.board.cards, searchOpen, searchQuery],
  );
  const [stacked, setStacked] = useState(false);
  const tidyTreeRef = useTidyTree(options);
  const canvasFile = useTldrFile(options);

  const onAction = useCallback(
    (action: OverflowAction) => {
      switch (action) {
        case "float":
          if (!stateRef.current.client.online) {
            showToast("Connect to the board before opening a floating view");
            return;
          }
          void floatCanvas(boardId, showToast);
          return;
        case "import-tldr": {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = ".tldr";
          input.onchange = () => {
            const file = input.files?.[0];
            if (file) void canvasFile(file);
          };
          input.click();
          return;
        }
        case "export-tldr":
          void canvasFile();
          return;
        case "image":
          openImagePicker();
          return;
        case "embed":
        case "moodboard":
        case "mermaid":
        case "text-to-diagram":
          setPopover(action);
          return;
        case "wireframe":
          void insertions.sendWireframe();
          return;
        case "tidy-tree":
          tidyTreeRef.current();
          return;
        default:
          setToolFromPointer(action);
      }
    },
    [boardId, canvasFile, insertions, openImagePicker, setPopover, setToolFromPointer, showToast, stateRef],
  );

  const toggleLock = useCallback(() => {
    setInstantUi(false);
    setLock(!toolLockedRef.current);
  }, [setInstantUi, setLock, toolLockedRef]);

  const panelToggles = usePanelToggles(setDrawer, setPopover, setOverlay);

  const onRestoreSnapshot = useCallback(
    async (snapshot: BoardSnapshot) => {
      const restored = await stateRef.current.restoreSnapshot(snapshot.sha);
      if (!restored) {
        showToast("Couldn’t restore that snapshot");
        return;
      }
      selection.clearAllSelections({ includeEngaged: true });
      showToast(`Restored snapshot ${snapshot.shortSha}`);
    },
    [selection, showToast, stateRef],
  );

  const cramped = stageCramped(
    camera.viewport.w,
    sidebarOpen && camera.viewport.w > DRAWER_MAX_PX,
    drawer,
  );
  const drawerRef = useRef(drawer);
  useLayoutEffect(() => {
    const drawerOpened = drawer !== drawerRef.current;
    drawerRef.current = drawer;
    if (!cramped || popover === null) return;
    if (drawerOpened) setPopover(null);
    else setDrawer(null);
  }, [cramped, drawer, popover, setDrawer, setPopover]);
  const stageFree = popover === null && !cramped;

  const onWelcome = useCallback(
    (action: WelcomeAction) => {
      if (action === "palette" || action === "shortcuts") setOverlay(action);
      else if (action === "note" || action === "pen") setToolFromPointer(action);
      else onAction(action);
    },
    [onAction, setOverlay, setToolFromPointer],
  );

  const runCommand = useCallback(
    (action: CommandAction) => {
      switch (action.kind) {
        case "fit":
          camera.fit();
          return;
        case "zoom-reset":
          camera.onZoomReset();
          return;
        case "search":
          setPopover("search");
          return;
        case "shortcuts":
          setOverlay("shortcuts");
          return;
        case "activity":
        case "timeline":
          setDrawer(action.kind);
          return;
        case "tidy":
          tidyTreeRef.current();
          return;
        case "feed":
          nav?.onOpenFeed();
          return;
        case "sidebar":
          nav?.onToggleSidebar();
          return;
        case "card":
          focusCard(action.id);
          return;
        case "frame":
          focusFrame(action.id);
          return;
        case "board":
          nav?.onSelectBoard(action.id);
          return;
        case "palette": {
          const palette = PALETTES.find((candidate) => candidate === action.id);
          if (palette) state.choosePalette(palette);
          return;
        }
      }
    },
    [camera, focusCard, focusFrame, nav, setDrawer, setOverlay, setPopover, state.choosePalette],
  );

  const commandContext = useCommandContext(options, overlay, runCommand);
  const searchActions = useSearchActions(options, searchQuery, setSearchQuery, setPopover);
  const notice = useConnectionNotice(options);
  useBottomRowStack(appRef, state.readonly, setStacked);
  usePanelPreload(state.loaded);

  return {
    stacked,
    stageFree,
    popover,
    setPopover,
    overlay,
    setOverlay,
    searchQuery,
    setSearchQuery,
    searchOpen,
    searchMatches,
    notice,
    commandContext,
    tidyTreeRef,
    onAction,
    toggleLock,
    ...panelToggles,
    onRestoreSnapshot,
    onWelcome,
    ...searchActions,
  };
}
