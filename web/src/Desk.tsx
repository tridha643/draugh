import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type ReactElement, type RefObject, type SetStateAction } from "react";
import { App } from "./App";
import type { WorkspaceNav } from "./hooks/canvasHelpers";
import { Presence } from "./components/motion";
import { Toaster } from "./components/Toaster";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import { sandboxOrigin } from "./engine/server-sync/cardUrls";
import { DEFAULT_BOARD_SLUG } from "../../src/domain/identifiers";
import { findTrustedSourceFrame } from "./engine/frameTrust";
import { parseBridgeMessage, sendCardAsset } from "./engine/bridge";
import { ToastStore } from "./engine/toasts";
import { activeHost, createDefaultRouter, portalTarget } from "./host";
import type { Palette } from "../../src/domain/board-values";
import {
  ACTIVE_BOARD_KEY,
  DRAWER_MAX_PX,
  SEED_WORKSPACE,
  SIDEBAR_KEY,
  adjacentBoardId,
  boardJumpIndex,
  boardOrder,
  boardSwitchStep,
  markSeen,
  nextUnread,
  patchBoard,
  projectGroups,
  sidebarOpenDefault,
  unreadTitle,
  type BoardActivity,
  type Workspace,
} from "./engine/workspace";
import { WorkspaceClient } from "./engine/workspaceClient";

const FeedPanel = lazy(() => import("./components/FeedPanel").then((m) => ({ default: m.FeedPanel })));

const UNDO_MS = 5000;
const REFRESH_DEBOUNCE_MS = 150;

const readStoredValue = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStoredValue = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

const BASE_TITLE = "Draugh";
const DRAWER_QUERY = `(max-width: ${DRAWER_MAX_PX}px)`;

const isTypingTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

const UNDO = "Undo";

function useWorkspaceEdits({
  client,
  toasts,
  workspace,
  setWorkspace,
  setHidden,
  pendingRef,
  refresh,
  selectBoard,
}: {
  readonly client: WorkspaceClient;
  readonly toasts: ToastStore;
  readonly workspace: Workspace;
  readonly setWorkspace: Dispatch<SetStateAction<Workspace>>;
  readonly setHidden: Dispatch<SetStateAction<ReadonlySet<string>>>;
  readonly pendingRef: RefObject<Map<string, () => Promise<void>>>;
  readonly refresh: () => Promise<void>;
  readonly selectBoard: (id: string) => void;
}) {
  const unhide = useCallback((key: string) => {
    setHidden((was) => new Set([...was].filter((k) => k !== key)));
  }, []);

  const deleteLater = useCallback(
    (key: string, label: string, commit: () => Promise<boolean>) => {
      setHidden((was) => new Set([...was, key]));
      const run = async (): Promise<void> => {
        pendingRef.current.delete(key);
        if (await commit()) {
          setWorkspace((ws) => ({
            ...ws,
            projects: ws.projects.filter((p) => `project:${p.id}` !== key),
            boards: ws.boards.filter((b) => b.id !== key),
          }));
        } else {
          toasts.show({ text: `Couldn’t delete “${label}”`, ms: UNDO_MS });
        }
        await refresh();
        unhide(key);
      };
      pendingRef.current.set(key, run);
      toasts.show({
        text: `Deleted “${label}”`,
        key: `delete:${key}`,
        ms: UNDO_MS,
        action: {
          label: UNDO,
          run: () => {
            pendingRef.current.delete(key);
            unhide(key);
          },
        },
        onExpire: () => void run(),
      });
    },
    [refresh, toasts, unhide],
  );

  const revert = useCallback(
    (text: string, restore: (ws: Workspace) => Workspace = (ws) => ws) => {
      setWorkspace(restore);
      toasts.show({ text, ms: UNDO_MS });
      void refresh();
    },
    [refresh, toasts],
  );

  const nameOf = useCallback((id: string) => workspace.boards.find((b) => b.id === id)?.name ?? id, [workspace]);

  const settle = useCallback(
    (id: string, settled: boolean) => {
      let settledToast: number | null = null;
      const apply = (value: boolean): void => {
        setWorkspace((ws) => patchBoard(ws, id, { settled: value }));
        void client.updateBoard(id, { settled: value }).then((ok) => {
          if (ok) return;
          if (value && settledToast !== null) toasts.dismiss(settledToast);
          revert(`Couldn’t ${value ? "settle" : "reopen"} “${nameOf(id)}”`, (ws) => patchBoard(ws, id, { settled: !value }));
        });
      };
      apply(settled);
      if (!settled) return;
      settledToast = toasts.show({ text: `Settled “${nameOf(id)}”`, key: `settle:${id}`, ms: UNDO_MS, action: { label: UNDO, run: () => apply(false) } });
    },
    [client, nameOf, revert, toasts],
  );

  const renameBoard = useCallback(
    (id: string, name: string) => {
      const before = nameOf(id);
      setWorkspace((ws) => patchBoard(ws, id, { name }));
      void client.updateBoard(id, { name }).then((ok) => {
        if (!ok) revert(`Couldn’t rename “${before}”`, (ws) => patchBoard(ws, id, { name: before }));
      });
    },
    [client, nameOf, revert],
  );

  const renameProject = useCallback(
    (id: string, name: string) => {
      const before = workspace.projects.find((p) => p.id === id)?.name ?? id;
      const named = (next: string) => (ws: Workspace): Workspace => ({ ...ws, projects: ws.projects.map((p) => (p.id === id ? { ...p, name: next } : p)) });
      setWorkspace(named(name));
      void client.renameProject(id, name).then((ok) => {
        if (!ok) revert(`Couldn’t rename “${before}”`, named(before));
      });
    },
    [client, revert, workspace],
  );

  const createProject = useCallback(
    (name: string) => {
      void client.createProject(name).then((id) => {
        if (id === null) revert("Couldn’t create project");
        else void refresh();
      });
    },
    [client, refresh, revert],
  );

  const createBoard = useCallback(
    (projectId: string, name: string) => {
      void client.createBoard(projectId, name).then((board) => {
        if (!board) {
          toasts.show({ text: "Couldn’t create board", ms: UNDO_MS });
          return;
        }
        setWorkspace((ws) => ({ ...ws, boards: [...ws.boards.filter((b) => b.id !== board.id), board] }));
        selectBoard(board.id);
        void refresh();
      });
    },
    [client, refresh, selectBoard, toasts],
  );

  const deleteBoard = useCallback(
    (id: string) => deleteLater(id, nameOf(id), () => client.deleteBoard(id)),
    [client, deleteLater, nameOf],
  );

  const deleteProject = useCallback(
    (id: string) => {
      const name = workspace.projects.find((p) => p.id === id)?.name ?? id;
      deleteLater(`project:${id}`, name, () => client.deleteProject(id));
    },
    [client, deleteLater, workspace],
  );

  return { settle, renameBoard, renameProject, createProject, createBoard, deleteBoard, deleteProject };
}

function useSidebarOpen() {
  const [open, setOpen] = useState(() => sidebarOpenDefault(readStoredValue(SIDEBAR_KEY), innerWidth));

  useEffect(() => {
    const query = matchMedia(DRAWER_QUERY);
    const onChange = (): void => setOpen(sidebarOpenDefault(readStoredValue(SIDEBAR_KEY), innerWidth));
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const toggleSidebar = useCallback(() => {
    setOpen((was) => {
      if (innerWidth > DRAWER_MAX_PX) writeStoredValue(SIDEBAR_KEY, was ? "0" : "1");
      return !was;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "b" || isTypingTarget(e.target)) return;
      e.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  return { open, setOpen, toggleSidebar };
}

export function Desk(): ReactElement {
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
  const [workspacePalette, setWorkspacePalette] = useState<Palette | null>(null);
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

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    const next = await client.load();
    if (next === null || version !== refreshVersion.current) return;
    setWorkspace(next);
    if (next.palette) setWorkspacePalette(next.palette);
    setLoaded(true);
  }, [client]);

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

  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const switchBoard = useCallback((step: -1 | 1) => {
    const next = adjacentBoardId(groupsRef.current, boardIdRef.current, step);
    if (next !== null) setChosenBoard(next);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const jump = boardJumpIndex(e);
      const target = jump === null ? null : (boardOrder(groupsRef.current)[jump] ?? null);
      const step = boardSwitchStep(e);
      if ((target === null && step === 0) || isTypingTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (target !== null) setChosenBoard(target);
      else if (step !== 0) switchBoard(step);
    };
    const onMessage = (e: MessageEvent): void => {
      const msg = parseBridgeMessage(e.data);
      if (msg?.kind !== "switch-board" && msg?.kind !== "asset") return;
      const frame = findTrustedSourceFrame(e, portalTarget().querySelectorAll("iframe"), sandboxOrigin());
      if (frame === null) return;
      if (msg.kind === "asset") void sendCardAsset(frame.contentWindow, msg.path);
      else switchBoard(msg.step);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("message", onMessage);
    };
  }, [switchBoard]);

  const openFeed = useCallback(() => setFeedOpen(true), []);
  const closeFeed = useCallback(() => setFeedOpen(false), []);

  useEffect(() => {
    const pending = pendingRef.current;
    const flush = (): void => {
      for (const commit of [...pending.values()]) void commit();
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
      <App
        key={boardId}
        boardId={boardId}
        sidebarOpen={open}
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
      <WorkspaceSidebar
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
