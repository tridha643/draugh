import { useCallback, useMemo, useRef } from "react";
import { canvasChanges, sameCanvas } from "../engine/server-sync/boardMerge";
import { type DeskClient } from "../engine/server-sync/deskClient";
import type { Board } from "../types";

type Canvas = Pick<Board, "ink" | "frames">;
const EMPTY_CANVAS: Canvas = { ink: [], frames: [] };
/** Quiet period before human ink / frame edits are sent as one `PUT /v1/board/canvas`. */
const CANVAS_SYNC_MS = 200;
/** Browsers cap the summed body of in-flight `keepalive` requests at 64 KiB; bigger saves use a plain fetch. */
const KEEPALIVE_MAX_BYTES = 60 * 1024;

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Saves human ink and frames as debounced `PUT /v1/board/canvas` calls, one at a time, and knows when the browser's
 * canvas is newer than the server's. `rereadBoard` must be stable; it runs once saves are done if a Board read left
 * its canvas out because of one.
 */
export function useCanvasSaves(client: DeskClient, rereadBoard: () => void) {
  /** The newest ink/frames, whether they still need a PUT, and how many PUTs are in flight. */
  const latestRef = useRef<Canvas>(EMPTY_CANVAS);
  const failedRef = useRef(false);
  const dirtyRef = useRef(false);
  const inflightRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  /** The canvas the server holds as far as this browser knows (loaded or last saved). */
  const syncedRef = useRef<Canvas>(EMPTY_CANVAS);
  /** Shapes and frames whose last save failed or may land late; the next save sends them again. */
  const resendRef = useRef(new Set<string>());
  /** Goes up when a canvas save starts or ends, so a Board read can tell that one ran beside it. */
  const saveCountRef = useRef(0);
  /** A Board read left its canvas out because of a save, so the Board is read again once saves are done. */
  const missedRef = useRef(false);

  const isBusy = useCallback(() => failedRef.current || dirtyRef.current || inflightRef.current > 0, []);

  const rereadMissedCanvas = useCallback(() => {
    if (!missedRef.current || isBusy()) return;
    missedRef.current = false;
    rereadBoard();
  }, [isBusy, rereadBoard]);

  /** Sends the canvas changes now. Saves go one at a time, except that a closing page also sends its changes at once. */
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
      const body = JSON.stringify(changes);
      const ids = [...changes.upsertShapes, ...changes.upsertFrames].map((item) => item.id).concat(changes.deleteShapeIds, changes.deleteFrameIds);
      return { latest, ids, saved: client.saveCanvas(body, keepalive && byteLength(body) < KEEPALIVE_MAX_BYTES) };
    };
    const send = async (resend: readonly string[] = []): Promise<void> => {
      for (const id of resend) resendRef.current.add(id);
      const { latest, ids, saved } = put();
      const ok = await saved;
      inflightRef.current -= 1;
      saveCountRef.current += 1;
      failedRef.current = !ok;
      if (ok) {
        syncedRef.current = latest;
        resendRef.current.clear();
      } else for (const id of ids) resendRef.current.add(id);
      rereadMissedCanvas();
    };
    if (!queued) chainRef.current = send();
    else if (!keepalive) chainRef.current = chainRef.current.then(() => send());
    else {
      const early = put();
      chainRef.current = Promise.all([chainRef.current, early.saved]).then(() => send(early.ids));
    }
  }, [client, rereadMissedCanvas]);

  const scheduleCanvas = useCallback((next: Board) => {
    if (!client.online) return;
    latestRef.current = { ink: next.ink, frames: next.frames };
    dirtyRef.current = true;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flushCanvas(false), CANVAS_SYNC_MS);
  }, [client, flushCanvas]);

  /** The local canvas wins while a save raced this read (until `rereadMissedCanvas`) or when the server's matches it. */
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
      /** Edits are waiting for their PUT. */
      hasUnsentEdits: (): boolean => dirtyRef.current,
      isSaveInFlight: (): boolean => inflightRef.current > 0,
      lastSaveFailed: (): boolean => failedRef.current,
      /** The next flush sends a failed save again. */
      retryFailedSave: (): void => {
        if (failedRef.current) dirtyRef.current = true;
      },
      /** Resolves once every save queued so far has settled. */
      savesSettled: (): Promise<void> => chainRef.current,
    }),
    [flushCanvas, keepLocalCanvas, rereadMissedCanvas, scheduleCanvas],
  );
}
