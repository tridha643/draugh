import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ToastStore } from "./engine/toasts";
import { patchBoard, type Workspace } from "./engine/workspace";
import type { WorkspaceClient } from "./engine/workspaceClient";

const UNDO_MS = 5000;

const UNDO = "Undo";

export function useWorkspaceEdits({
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
