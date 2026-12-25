import { useCallback, useMemo, useRef } from "react";
import { canvasChanges, sameCanvas } from "../engine/server-sync/canvasChanges";
import { type DeskClient } from "../engine/server-sync/deskClient";
import type { Board } from "../types";

type Canvas = Pick<Board, "ink" | "frames">;
const EMPTY_CANVAS: Canvas = { ink: [], frames: [] };
const CANVAS_SYNC_MS = 200;
const SHARED_KEEPALIVE_QUOTA_BYTES = 64 * 1024;
const KEEPALIVE_BODY_LIMIT_BYTES = SHARED_KEEPALIVE_QUOTA_BYTES - 4 * 1024;

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

export function useCanvasSaves(client: DeskClient, rereadBoard: () => void) {
  const latestRef = useRef<Canvas>(EMPTY_CANVAS);
  const failedRef = useRef(false);
  const dirtyRef = useRef(false);
  const inflightRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const syncedRef = useRef<Canvas>(EMPTY_CANVAS);
  const resendRef = useRef(new Set<string>());
  const savingIds = useRef(new Set<readonly string[]>());
  const saveCountRef = useRef(0);
  const missedRef = useRef(false);

  const isBusy = useCallback(() => failedRef.current || dirtyRef.current || inflightRef.current > 0, []);

  const rereadMissedCanvas = useCallback(() => {
    if (!missedRef.current || isBusy()) return;
    missedRef.current = false;
    rereadBoard();
  }, [isBusy, rereadBoard]);

  const backUpCanvas = useCallback(() => {
    if (!client.layout.guard) return;
    const pending = new Set(resendRef.current);
    for (const ids of savingIds.current) for (const id of ids) pending.add(id);
    client.layout.canvas(syncedRef.current, latestRef.current, pending);
  }, [client]);

  const flushCanvas = useCallback((keepalive: boolean) => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    const queued = inflightRef.current > 0;
    inflightRef.current += 1;
    saveCountRef.current += 1;
    const put = () => {
      const latest = latestRef.current;
      const changes = canvasChanges(syncedRef.current, latest, resendRef.current);
      if (!changes) return { latest, ids: [], saved: Promise.resolve(true) };
      const body = JSON.stringify({ ...changes, layoutGuard: client.layout.guard });
      const ids = [...changes.upsertShapes, ...changes.upsertFrames].map((item) => item.id).concat(changes.deleteShapeIds, changes.deleteFrameIds);
      savingIds.current.add(ids);
      return { latest, ids, saved: client.saveCanvas(body, keepalive && byteLength(body) < KEEPALIVE_BODY_LIMIT_BYTES) };
    };
    const send = async (resend: readonly string[] = []): Promise<void> => {
      savingIds.current.delete(resend);
      for (const id of resend) resendRef.current.add(id);
      const { latest, ids, saved } = put();
      const ok = await saved;
      savingIds.current.delete(ids);
      inflightRef.current -= 1;
      saveCountRef.current += 1;
      failedRef.current = !ok;
      if (ok) {
        syncedRef.current = latest;
        resendRef.current.clear();
        backUpCanvas();
      } else for (const id of ids) resendRef.current.add(id);
      rereadMissedCanvas();
    };
    if (!queued) chainRef.current = send();
    else if (!keepalive) chainRef.current = chainRef.current.then(() => send());
    else {
      const early = put();
      chainRef.current = Promise.all([chainRef.current, early.saved]).then(() => send(early.ids));
    }
  }, [backUpCanvas, client, rereadMissedCanvas]);

  const scheduleCanvas = useCallback((next: Board) => {
    if (!client.online || client.readonly) return;
    latestRef.current = { ink: next.ink, frames: next.frames };
    backUpCanvas();
    dirtyRef.current = true;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flushCanvas(false), CANVAS_SYNC_MS);
  }, [backUpCanvas, client, flushCanvas]);

  const keepLocalCanvas = useCallback((savesBeforeRead: number, server: Board): boolean => {
    if (isBusy() || saveCountRef.current !== savesBeforeRead) missedRef.current = true;
    return missedRef.current || sameCanvas(server, syncedRef.current);
  }, [isBusy]);

  return useMemo(
    () => ({
      flushCanvas,
      scheduleCanvas,
      keepLocalCanvas,
      rereadMissedCanvas,
      saveCount: (): number => saveCountRef.current,
      serverCanvas: (): Canvas => syncedRef.current,
      setServerCanvas: (canvas: Canvas): void => {
        syncedRef.current = canvas;
      },
      hasUnsentEdits: (): boolean => dirtyRef.current,
      isSaveInFlight: (): boolean => inflightRef.current > 0,
      lastSaveFailed: (): boolean => failedRef.current,
      retryFailedSave: (): void => {
        if (failedRef.current) dirtyRef.current = true;
      },
      savesSettled: (): Promise<void> => chainRef.current,
    }),
    [flushCanvas, keepLocalCanvas, rereadMissedCanvas, scheduleCanvas],
  );
}

export type CanvasSaves = ReturnType<typeof useCanvasSaves>;
