import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { loadCommandPalette, loadSearchBar, loadSelectionToolbar } from "../components/panelLoaders";
import { prefersReducedMotion } from "../components/motion";
import { loadRiggingBox } from "../components/CanvasStage";
import type { WelcomeAction } from "../components/BoardWelcome";
import { PALETTE_LABELS } from "../components/CollapsibleDock";
import type { BoardSnapshot } from "../engine/activity";
import { primitiveFrames } from "../engine/agentCanvas";
import {
  criticallyDampedGlide,
  GLIDE_OMEGA_AUTO,
  unionBoundsOrNull,
} from "../engine/camera";
import { floatCanvas } from "../engine/floatingCanvas";
import { DRAWER_MAX_PX } from "../engine/workspace";
import { filterCardIds, orderBoardStops, type OrderedCard } from "../engine/cardOrder";
import {
  bottomRowStacks,
  connectionNotice,
  stageCramped,
  type ConnectionNotice,
} from "../engine/chrome";
import type { CommandAction, CommandContext } from "../engine/commands";
import type { OverflowAction } from "../engine/dockPins";
import type { ToastStore } from "../engine/toasts";
import { queryCardEl } from "./gestureDom";
import { type Tool } from "../types";
import { PALETTES } from "../../../src/domain/board-values";
import type { useBoardState } from "../useBoardState";
import {
  CONNECTION_GRACE_MS,
  MOD_KEY,
  newId,
  NO_PRIMITIVES,
  TIDY_SPRING_MS,
  type Drawer,
  type OverlayModal,
  type Popover,
  type WorkspaceNav,
} from "./canvasHelpers";
import type { CameraController } from "./useCameraController";
import type { CardInsertionsController } from "./useCardInsertions";
import type { SelectionController } from "./useSelectionState";

type BoardStateHandle = ReturnType<typeof useBoardState>;

export interface UseBoardChromeOptions {
  readonly boardId: string;
  readonly sidebarOpen: boolean;
  readonly state: BoardStateHandle;
  readonly stateRef: React.RefObject<BoardStateHandle>;
  readonly appRef: React.RefObject<HTMLDivElement | null>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly camera: CameraController;
  readonly selection: SelectionController;
  readonly insertions: CardInsertionsController;
  readonly orderedCards: readonly OrderedCard[];
  readonly focusCard: (cardId: string) => void;
  readonly focusFrame: (frameId: string) => void;
  readonly toasts: ToastStore;
  readonly showToast: (text: string) => void;
  readonly nav?: WorkspaceNav;
  readonly openImagePicker: () => void;
  readonly setToolFromPointer: (tool: Tool) => void;
  readonly setInstantUi: (instant: boolean) => void;
  readonly drawer: Drawer | null;
  readonly setDrawer: React.Dispatch<React.SetStateAction<Drawer | null>>;
  readonly toolLockedRef: React.RefObject<boolean>;
  readonly setLock: (locked: boolean) => void;
}

export interface BoardChromeController {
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
  readonly onToggleDrawer: (drawer: Drawer) => void;
  readonly closeActivity: () => void;
  readonly closeTimeline: () => void;
  readonly closeDialog: () => void;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly closeOverlay: () => void;
  readonly onRestoreSnapshot: (snapshot: BoardSnapshot) => Promise<void>;
  readonly onWelcome: (action: WelcomeAction) => void;
  readonly onSearchChange: (query: string) => void;
  readonly onSearchSubmit: () => void;
  readonly onSearchClose: () => void;
}

export function useBoardChrome(options: UseBoardChromeOptions): BoardChromeController {
  const {
    boardId,
    sidebarOpen,
    state,
    stateRef,
    appRef,
    worldRef,
    camera,
    selection,
    insertions,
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
  const tidyAnimRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (tidyAnimRef.current !== null) cancelAnimationFrame(tidyAnimRef.current);
    },
    [],
  );

  /** Smoothly animate all cards into a clean horizontal tree layout with a critically damped spring, then commit once. */
  const tidyTree = useCallback(() => {
    void import("../engine/treeLayout").then(({ computeTreeLayout }) => {
      const boardState = stateRef.current;
      const present = boardState.present();
      if (present.cards.length < 2) return;
      const layoutTargets = computeTreeLayout(present.cards, present.edges);
      const movedCards = present.cards.filter((card) => {
        const next = layoutTargets.get(card.id);
        return (
          next !== undefined &&
          (Math.abs(next.x - card.frame.x) > 1 || Math.abs(next.y - card.frame.y) > 1)
        );
      });
      if (movedCards.length === 0) {
        showToast("Tree already tidy");
        return;
      }
      const finish = (): void => {
        tidyAnimRef.current = null;
        const latest = boardState.present();
        const nextCards = latest.cards.map((card) => {
          const target = layoutTargets.get(card.id);
          return target ? { ...card, frame: { ...card.frame, x: target.x, y: target.y } } : card;
        });
        boardState.commitBoard({ ...latest, cards: nextCards });
        const bounds = unionBoundsOrNull(nextCards.map((card) => card.frame));
        if (bounds) camera.glideToBounds(bounds, 80, GLIDE_OMEGA_AUTO);
        showToast("Tidied into tree");
      };
      if (tidyAnimRef.current !== null) cancelAnimationFrame(tidyAnimRef.current);
      if (prefersReducedMotion()) {
        finish();
        return;
      }
      const entries = movedCards.flatMap((card) => {
        const element = queryCardEl(worldRef.current, card.id);
        const targetFrame = layoutTargets.get(card.id);
        return element && targetFrame
          ? [{ element, fromX: card.frame.x, fromY: card.frame.y, toX: targetFrame.x, toY: targetFrame.y }]
          : [];
      });
      const startedAt = performance.now();
      const tick = (now: number): void => {
        const progress = Math.min(1, (now - startedAt) / TIDY_SPRING_MS);
        const eased = criticallyDampedGlide(progress);
        for (const entry of entries) {
          const x = entry.fromX + (entry.toX - entry.fromX) * eased;
          const y = entry.fromY + (entry.toY - entry.fromY) * eased;
          entry.element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
        if (progress >= 1) {
          finish();
          return;
        }
        tidyAnimRef.current = requestAnimationFrame(tick);
      };
      tidyAnimRef.current = requestAnimationFrame(tick);
    });
  }, [camera, showToast, stateRef, worldRef]);
  const tidyTreeRef = useRef(tidyTree);
  tidyTreeRef.current = tidyTree;

  const canvasFile = useCallback(async (file?: File) => {
    const root = appRef.current;
    const notify = (text: string, warnings: string[]) =>
      toasts.show({ text: [text, ...warnings].join(". "), ms: warnings.length ? 8500 : 3000 });
    try {
      if (file) {
        const [{ importTldr }, json] = await Promise.all([import("../engine/tldrImport"), file.text()]);
        const current = stateRef.current;
        if (!root || appRef.current !== root || current.readonly || !current.loaded) return;
        const { next, bounds, warnings } = importTldr(current.present(), json, newId("tldr"));
        current.commitBoard(next);
        selection.clearAllSelections({ includeEngaged: true });
        setToolFromPointer("select");
        camera.glideToBounds(bounds, 80, GLIDE_OMEGA_AUTO);
        notify("Imported canvas", warnings);
      } else {
        const { exportTldr } = await import("../engine/tldrExport");
        if (!root || appRef.current !== root) return;
        const { json, warnings } = exportTldr(stateRef.current.present());
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        link.download = boardId + ".tldr";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        notify("Exported canvas", warnings);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not process .tldr file");
    }
  }, [appRef, boardId, camera, selection, setToolFromPointer, showToast, stateRef, toasts]);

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

  const onToggleDrawer = useCallback(
    (target: Drawer) => setDrawer((current) => (current === target ? null : target)),
    [setDrawer],
  );
  const closeActivity = useCallback(
    () => setDrawer((current) => (current === "activity" ? null : current)),
    [setDrawer],
  );
  const closeTimeline = useCallback(
    () => setDrawer((current) => (current === "timeline" ? null : current)),
    [setDrawer],
  );
  const closeDialog = useCallback(
    () => setPopover((current) => (current === "search" || current === "overflow" ? current : null)),
    [setPopover],
  );
  const onMenuOpenChange = useCallback(
    (open: boolean) => {
      setPopover((current) => {
        if (open) return "overflow";
        return current === "overflow" ? null : current;
      });
    },
    [setPopover],
  );
  const closeOverlay = useCallback(() => setOverlay(null), [setOverlay]);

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

  // Where a drawer leaves no room beside it, the drawer and the popovers above the dock take turns: the newer one stays.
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

  const commandContext = useMemo<CommandContext | null>(() => {
    if (overlay !== "palette") return null;
    const allFrames = [
      ...state.board.frames,
      ...primitiveFrames(state.board.primitives ?? NO_PRIMITIVES),
    ];
    const layerFrames = orderBoardStops(state.board.cards, state.board.edges, allFrames)
      .filter((stop) => stop.kind === "frame")
      .map((stop) => ({ id: stop.id, name: stop.title }));
    return {
      readonly: state.readonly,
      mod: MOD_KEY,
      activeCardId: selection.engaged ?? (selection.selection.size === 1 ? [...selection.selection][0] ?? null : null),
      cards: orderedCards.map(({ card: { id, title, kind }, parentId }) => ({ id, title, kind, parentId })),
      frames: layerFrames,
      boards: nav?.boards ?? null,
      boardId,
      palettes: PALETTES.map((id) => ({ id, label: PALETTE_LABELS[id] })),
      palette: state.palette,
      run: runCommand,
    };
  }, [
    boardId,
    nav,
    orderedCards,
    overlay,
    runCommand,
    selection.engaged,
    selection.selection,
    state.board.cards,
    state.board.edges,
    state.board.frames,
    state.board.primitives,
    state.palette,
    state.readonly,
  ]);

  const onSearchChange = useCallback(
    (nextQuery: string) => {
      setSearchQuery(nextQuery);
      const cards = stateRef.current.present().cards;
      const hits = filterCardIds(cards, nextQuery);
      if (!hits || hits.size === 0) return;
      const bounds = unionBoundsOrNull(cards.filter((card) => hits.has(card.id)).map((card) => card.frame));
      if (bounds) camera.glideToBounds(bounds, 72, GLIDE_OMEGA_AUTO);
    },
    [camera, setSearchQuery, stateRef],
  );

  const onSearchSubmit = useCallback(() => {
    const hits = filterCardIds(stateRef.current.present().cards, searchQuery);
    // Enter on a typo keeps the query to fix instead of closing the search.
    if (hits?.size === 0) return;
    const firstCard = hits
      ? orderedCards.find((entry) => hits.has(entry.card.id))?.card
      : orderedCards[0]?.card;
    setPopover(null);
    setSearchQuery("");
    if (firstCard) focusCard(firstCard.id);
  }, [focusCard, orderedCards, searchQuery, setPopover, setSearchQuery, stateRef]);

  const onSearchClose = useCallback(() => {
    setPopover((current) => (current === "search" ? null : current));
    setSearchQuery("");
  }, [setPopover, setSearchQuery]);

  /** The connection pill: shown once trouble outlasts the grace, and a toast marks the recovery. */
  const link = connectionNotice(state.status, state.pendingWrites);
  const [linkShown, setLinkShown] = useState(false);
  const linkShownRef = useRef(false);
  const linkDown = link !== null;
  useEffect(() => {
    if (!linkDown) {
      if (linkShownRef.current) toasts.show({ text: "Back online", key: "connection" });
      linkShownRef.current = false;
      setLinkShown(false);
      return;
    }
    const timer = setTimeout(() => {
      linkShownRef.current = true;
      setLinkShown(true);
    }, CONNECTION_GRACE_MS);
    return () => clearTimeout(timer);
  }, [linkDown, toasts]);
  const notice = linkShown ? link : null;

  // The dock grows as tools are pinned, so whether the bottom row fits is measured, not guessed from the viewport.
  useLayoutEffect(() => {
    const app = appRef.current;
    if (!app) return;
    const parts = [".dock:not(.dock--tucked)", ".view-controls", ".palette-switcher"].map(
      (selector) => app.querySelector<HTMLElement>(selector),
    );
    const measure = (): void => {
      const [dock = 0, left = 0, right = 0] = parts.map((element) => element?.offsetWidth ?? 0);
      setStacked(bottomRowStacks(app.clientWidth, dock, left, right));
    };
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(app);
    for (const element of parts) {
      if (element) resizeObserver.observe(element);
    }
    measure();
    return () => resizeObserver.disconnect();
  }, [appRef, state.readonly]);

  // Preload interactive on-demand chunks while idle so ⌘K, `/` search, and selection toolbar open instantaneously.
  useEffect(() => {
    if (!state.loaded) return;
    const warm = (): void => {
      void loadCommandPalette();
      void loadSelectionToolbar();
      void loadSearchBar();
      void loadRiggingBox();
    };
    const requestIdle =
      typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    if (requestIdle) {
      const handle = requestIdle(warm, { timeout: 1500 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(warm, 600);
    return () => clearTimeout(timer);
  }, [state.loaded]);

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
    onToggleDrawer,
    closeActivity,
    closeTimeline,
    closeDialog,
    onMenuOpenChange,
    closeOverlay,
    onRestoreSnapshot,
    onWelcome,
    onSearchChange,
    onSearchSubmit,
    onSearchClose,
  };
}
