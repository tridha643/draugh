import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { App } from "./App";
import { Presence } from "./components/motion";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import { DEFAULT_BOARD_ID } from "./engine/boardSync";
import { isOwnFrameSource, parseBridgeMessage } from "./engine/bridge";
import { activeHost, createDefaultRouter } from "./host";
import type { Palette } from "./types";
import {
  ACTIVE_BOARD_KEY,
  DRAWER_MAX_PX,
  SEED_WORKSPACE,
  SIDEBAR_KEY,
  WorkspaceClient,
  adjacentBoardId,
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

/** The feed opens on demand, so it loads as its own chunk. */
const FeedPanel = lazy(() => import("./components/FeedPanel").then((m) => ({ default: m.FeedPanel })));

/** How long Settle and Delete stay undoable from their toast. */
const UNDO_MS = 5000;
/** Coalesces a burst of `workspace.updated` events (one per card write) into one `GET /v1/workspace`. */
const REFRESH_DEBOUNCE_MS = 150;

const readStored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStored = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or blocked storage: the choice lasts only this page load.
  }
};

/** Tab title without the unread counter. */
const BASE_TITLE = "Draugh";
const DRAWER_QUERY = `(max-width: ${DRAWER_MAX_PX}px)`;

/** True while the viewport is drawer-width, following resizes and rotation. */
function useDrawerViewport(): boolean {
  const [narrow, setNarrow] = useState(() => matchMedia(DRAWER_QUERY).matches);
  useEffect(() => {
    const query = matchMedia(DRAWER_QUERY);
    const onChange = (): void => setNarrow(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

interface Toast {
  readonly id: number;
  readonly text: string;
  readonly undo: () => void;
}

/** A delete waiting out its undo window, keyed by board id or `project:<id>`. */
interface PendingDelete {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly commit: () => Promise<boolean>;
}

/** The sidebar of projects and boards around one `App` per active board; switching boards remounts `App`. */
export function Desk(): ReactElement {
  const host = useMemo(activeHost, []);
  const router = useMemo(() => host.router ?? createDefaultRouter(), [host]);
  const client = useMemo(() => new WorkspaceClient(), []);
  const [readonly, setReadonly] = useState(host.readonly === true);
  const [workspace, setWorkspace] = useState<Workspace>(SEED_WORKSPACE);
  const [loaded, setLoaded] = useState(false);
  const [chosenBoard, setChosenBoard] = useState(
    () => router.get().boardId || readStored(ACTIVE_BOARD_KEY) || DEFAULT_BOARD_ID,
  );
  const [open, setOpen] = useState(() => sidebarOpenDefault(readStored(SIDEBAR_KEY), innerWidth));
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const [workspacePalette, setWorkspacePalette] = useState<Palette | null>(null);
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const [feedOpen, setFeedOpen] = useState(false);
  const [activityTick, setActivityTick] = useState(0);
  const narrow = useDrawerViewport();
  const pendingRef = useRef(new Map<string, PendingDelete>());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const groups = useMemo(() => projectGroups(workspace, hidden), [workspace, hidden]);
  const listed = groups.some((g) => g.active.some((b) => b.id === chosenBoard) || g.settled.some((b) => b.id === chosenBoard));
  const boardId = loaded && !listed ? DEFAULT_BOARD_ID : chosenBoard;

  const refresh = useCallback(async () => {
    const next = await client.load();
    if (next === null) return;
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
        setActivityTick((n) => n + 1);
      }
      if (refreshTimerRef.current !== null) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS);
    },
    [refresh],
  );

  // Opening a board is seeing it; the tab title counts the boards still waiting.
  useEffect(() => {
    setUnread((was) => markSeen(was, boardId));
  }, [boardId]);

  useEffect(() => {
    document.title = unreadTitle(BASE_TITLE, unread.size);
  }, [unread]);

  useEffect(() => {
    writeStored(ACTIVE_BOARD_KEY, boardId);
    router.navigate({ boardId }, { replace: true });
  }, [boardId, router]);

  useEffect(() => router.subscribe((route) => setChosenBoard(route.boardId || DEFAULT_BOARD_ID)), [router]);

  const toggleSidebar = useCallback(() => {
    setOpen((was) => {
      writeStored(SIDEBAR_KEY, was ? "0" : "1");
      return !was;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "b" || isTyping(e.target)) return;
      e.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  /** On drawer-width viewports picking a board also closes the drawer, without changing the saved desktop choice. */
  const selectBoard = useCallback(
    (id: string) => {
      setChosenBoard(id);
      if (narrow) setOpen(false);
    },
    [narrow],
  );

  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const switchBoard = useCallback((step: -1 | 1) => {
    const next = adjacentBoardId(groupsRef.current, boardIdRef.current, step);
    if (next !== null) setChosenBoard(next);
  }, []);

  // Cmd+Option+Up/Down (or Alt+[ / Alt+]) walks the sidebar's boards; capture runs it before board-level arrow nudges.
  // A focused card iframe never lets the key reach this window, so its bridge forwards it as `desk:switch-board`.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const step = boardSwitchStep(e);
      if (step === 0 || isTyping(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      switchBoard(step);
    };
    const onMessage = (e: MessageEvent): void => {
      const msg = parseBridgeMessage(e.data);
      if (msg?.kind === "switch-board" && isOwnFrameSource(e.source, document.querySelectorAll("iframe"))) switchBoard(msg.step);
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

  const showToast = useCallback((text: string, undo: () => void) => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, undo });
    toastTimerRef.current = setTimeout(() => setToast(null), UNDO_MS);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  const unhide = useCallback((key: string) => {
    setHidden((was) => new Set([...was].filter((k) => k !== key)));
  }, []);

  /** Hides the row now and deletes it once the undo window passes (or the page hides first). */
  const deleteLater = useCallback(
    (key: string, label: string, commit: () => Promise<boolean>) => {
      setHidden((was) => new Set([...was, key]));
      const run = async (): Promise<boolean> => {
        pendingRef.current.delete(key);
        const ok = await commit();
        await refresh();
        unhide(key);
        return ok;
      };
      pendingRef.current.set(key, { timer: setTimeout(() => void run(), UNDO_MS), commit: run });
      showToast(`Deleted “${label}”`, () => {
        const pending = pendingRef.current.get(key);
        if (pending !== undefined) clearTimeout(pending.timer);
        pendingRef.current.delete(key);
        unhide(key);
        dismissToast();
      });
    },
    [dismissToast, refresh, showToast, unhide],
  );

  useEffect(() => {
    const pending = pendingRef.current;
    const flush = (): void => {
      for (const { timer, commit } of [...pending.values()]) {
        clearTimeout(timer);
        void commit();
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  const nameOf = useCallback((id: string) => workspace.boards.find((b) => b.id === id)?.name ?? id, [workspace]);

  const settle = useCallback(
    (id: string, settled: boolean) => {
      const apply = (value: boolean): void => {
        setWorkspace((ws) => patchBoard(ws, id, { settled: value }));
        void client.updateBoard(id, { settled: value }).then((ok) => (ok ? undefined : refresh()));
      };
      apply(settled);
      if (settled) {
        showToast(`Settled “${nameOf(id)}”`, () => {
          apply(false);
          dismissToast();
        });
      }
    },
    [client, dismissToast, nameOf, refresh, showToast],
  );

  const renameBoard = useCallback(
    (id: string, name: string) => {
      setWorkspace((ws) => patchBoard(ws, id, { name }));
      void client.updateBoard(id, { name }).then((ok) => (ok ? undefined : refresh()));
    },
    [client, refresh],
  );

  const renameProject = useCallback(
    (id: string, name: string) => {
      setWorkspace((ws) => ({ ...ws, projects: ws.projects.map((p) => (p.id === id ? { ...p, name } : p)) }));
      void client.renameProject(id, name).then((ok) => (ok ? undefined : refresh()));
    },
    [client, refresh],
  );

  const createProject = useCallback(
    (name: string) => {
      void client.createProject(name).then(refresh);
    },
    [client, refresh],
  );

  const createBoard = useCallback(
    (projectId: string, name: string) => {
      void client.createBoard(projectId, name).then(async (id) => {
        await refresh();
        if (id !== null) setChosenBoard(id);
      });
    },
    [client, refresh],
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

  return (
    <>
      <App
        key={boardId}
        boardId={boardId}
        sidebarOpen={open}
        workspacePalette={workspacePalette}
        onPaletteChange={setWorkspacePalette}
        onWorkspaceChange={onWorkspaceChange}
        onReadonlyChange={setReadonly}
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
          {(leaving) => <FeedPanel client={client} activeBoardId={boardId} unread={unread} refreshKey={activityTick} onSelect={selectBoard} onClose={closeFeed} leaving={leaving} />}
        </Presence>
      </Suspense>
      {toast && (
        <div key={toast.id} className="toast ws-toast" role="status">
          <span>{toast.text}</span>
          <button type="button" className="toast__action" onClick={toast.undo}>
            Undo
          </button>
        </div>
      )}
    </>
  );
}
