import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactElement } from "react";
import { App } from "./App";
import type { WorkspaceNav } from "./hooks/boardPanels";
import { Presence } from "./components/motion";
import { Toaster } from "./components/Toaster";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import { DEFAULT_BOARD_SLUG } from "../../src/domain/identifiers";
import { ToastStore } from "./engine/toasts";
import { activeHost, createDefaultRouter } from "./host";
import {
  ACTIVE_BOARD_KEY,
  DRAWER_MAX_PX,
  SEED_WORKSPACE,
  markSeen,
  nextUnread,
  projectGroups,
  unreadTitle,
  type BoardActivity,
  type Workspace,
} from "./engine/workspace";
import { WorkspaceClient } from "./engine/workspaceClient";
import { readStoredValue, writeStoredValue } from "./deskStorage";
import { useDeskNavigation } from "./useDeskNavigation";
import { useSidebarOpen } from "./useSidebarOpen";
import { useWorkspaceEdits } from "./useWorkspaceEdits";
import { useWorkspacePalette } from "./useWorkspacePalette";

const FeedPanel = lazy(() => import("./components/FeedPanel").then((m) => ({ default: m.FeedPanel })));

const REFRESH_DEBOUNCE_MS = 150;

const BASE_TITLE = "Draugh";

interface DeskProps {
  readonly AppView?: ComponentType<ComponentProps<typeof App>>;
  readonly SidebarView?: ComponentType<ComponentProps<typeof WorkspaceSidebar>>;
}

export function Desk({ AppView = App, SidebarView = WorkspaceSidebar }: DeskProps): ReactElement {
  const host = useMemo(activeHost, []);
  const router = useMemo(() => host.router ?? createDefaultRouter(), [host]);
  const client = useMemo(() => new WorkspaceClient(), []);
  const [readonly, setReadonly] = useState(host.readonly === true);
  const [workspace, setWorkspace] = useState<Workspace>(SEED_WORKSPACE);
  const [loaded, setLoaded] = useState(false);
  const [chosenBoard, setChosenBoard] = useState(
    () => router.get().boardId || readStoredValue(ACTIVE_BOARD_KEY) || DEFAULT_BOARD_SLUG,
  );
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const toasts = useMemo(() => new ToastStore(), []);
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const [feedOpen, setFeedOpen] = useState(false);
  const [revealCardId, setRevealCardId] = useState<string | null>(null);
  const [activityTick, setActivityTick] = useState(0);
  const pendingRef = useRef(new Map<string, () => Promise<void>>());
  const refreshVersion = useRef(0);
  const feedDirty = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const groups = useMemo(() => projectGroups(workspace, hidden), [workspace, hidden]);
  const listed = groups.some((g) => g.active.some((b) => b.id === chosenBoard) || g.settled.some((b) => b.id === chosenBoard));
  const boardId = loaded && !listed ? DEFAULT_BOARD_SLUG : chosenBoard;
  const { workspacePalette, setWorkspacePalette, themePicker } = useWorkspacePalette(client, boardId);

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    const next = await client.load();
    if (next === null || version !== refreshVersion.current) return;
    setWorkspace(next);
    if (next.palette) setWorkspacePalette(next.palette);
    setLoaded(true);
  }, [client, setWorkspacePalette]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;

  const onWorkspaceChange = useCallback(
    (activity: BoardActivity | null) => {
      if (activity !== null) {
        setUnread((was) => nextUnread(was, activity, boardIdRef.current));
      }
      feedDirty.current ||= !activity?.marksOnly;
      if (refreshTimerRef.current !== null) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        if (feedDirty.current) setActivityTick((n) => n + 1);
        feedDirty.current = false;
        void refresh();
      }, REFRESH_DEBOUNCE_MS);
    },
    [refresh],
  );

  useEffect(() => {
    setUnread((was) => markSeen(was, boardId));
  }, [boardId]);

  const boardName = loaded ? workspace.boards.find((b) => b.id === boardId)?.name : undefined;
  useEffect(() => {
    document.title = unreadTitle(boardName ? `${boardName} · ${BASE_TITLE}` : BASE_TITLE, unread.size);
  }, [boardName, unread]);

  const routedRef = useRef(false);
  const standIn = boardId !== chosenBoard;
  useEffect(() => {
    writeStoredValue(ACTIVE_BOARD_KEY, boardId);
    const arrived = (router.get().boardId || DEFAULT_BOARD_SLUG) === boardId;
    router.navigate({ boardId }, { replace: !routedRef.current || arrived || standIn });
    routedRef.current = true;
  }, [boardId, router, standIn]);

  useEffect(() => router.subscribe((route) => setChosenBoard(route.boardId || DEFAULT_BOARD_SLUG)), [router]);

  const { open, setOpen, toggleSidebar } = useSidebarOpen();

  const selectBoard = useCallback((id: string) => {
    setChosenBoard(id);
    if (innerWidth <= DRAWER_MAX_PX) setOpen(false);
  }, []);

  const openFeedCard = useCallback(
    (id: string, cardId: string) => {
      selectBoard(id);
      setRevealCardId(cardId);
    },
    [selectBoard],
  );
  const onCardRevealed = useCallback(() => setRevealCardId(null), []);

  useDeskNavigation(groups, boardId, setChosenBoard);

  const openFeed = useCallback(() => setFeedOpen(true), []);
  const closeFeed = useCallback(() => setFeedOpen(false), []);

  useEffect(() => {
    const pending = pendingRef.current;
    const flush = (): void => {
      for (const commit of pending.values()) void commit();
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      flush();
    };
  }, []);

  const { settle, renameBoard, renameProject, createProject, createBoard, deleteBoard, deleteProject } = useWorkspaceEdits({
    client,
    toasts,
    workspace,
    setWorkspace,
    setHidden,
    pendingRef,
    refresh,
    selectBoard,
  });

  const nav = useMemo<WorkspaceNav>(
    () => ({
      boards: groups.flatMap((g) => [...g.active, ...g.settled].map((b) => ({ id: b.id, name: b.name, project: g.project.name }))),
      onSelectBoard: selectBoard,
      onOpenFeed: openFeed,
      onToggleSidebar: toggleSidebar,
    }),
    [groups, openFeed, selectBoard, toggleSidebar],
  );

  return (
    <div className="desk">
      <AppView
        key={boardId}
        boardId={boardId}
        workspacePalette={workspacePalette}
        onPaletteChange={setWorkspacePalette}
        onWorkspaceChange={onWorkspaceChange}
        onReadonlyChange={setReadonly}
        toasts={toasts}
        nav={readonly ? undefined : nav}
        revealCardId={revealCardId}
        onCardRevealed={onCardRevealed}
      />
      {!readonly && (
      <SidebarView
        hideBrand={host.hideBrand === true}
        groups={groups}
        activeBoardId={boardId}
        unread={unread}
        open={open}
        onToggle={toggleSidebar}
        onSelect={selectBoard}
        onCreateProject={createProject}
        onRenameProject={renameProject}
        onDeleteProject={deleteProject}
        onCreateBoard={createBoard}
        onRenameBoard={renameBoard}
        onSettle={settle}
        onDeleteBoard={deleteBoard}
        onOpenFeed={openFeed}
        {...themePicker}
      />
      )}
      <Suspense fallback={null}>
        <Presence show={!readonly && feedOpen}>
          {(leaving) => <FeedPanel client={client} activeBoardId={boardId} unread={unread} refreshKey={activityTick} onSelect={openFeedCard} onClose={closeFeed} leaving={leaving} />}
        </Presence>
      </Suspense>
      <Toaster store={toasts} />
    </div>
  );
}
