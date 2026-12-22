import { existsSync, readFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { DeskEvent } from "../../domain/api.ts";
import type { InstanceId } from "../../domain/board-ids.ts";
import type { EventBusOptions } from "./bus.ts";

const Cursors = Schema.Record(Schema.String, Schema.Int);
const decodeEventLine = Schema.decodeUnknownOption(Schema.fromJsonString(DeskEvent));

const createLineAppender = (path: string) => {
  let pending: string[] = [];
  let handle: FileHandle | null = null;
  let activeWrite: Promise<void> = Promise.resolve();
  let queuedFlush: Promise<void> | null = null;

  const flushBatch = async (): Promise<void> => {
    queuedFlush = null;
    if (pending.length === 0) return;
    const batch = pending.length === 1 ? (pending[0] ?? "") : pending.join("");
    pending = [];
    handle ??= await open(path, "a");
    await handle.write(batch, null, "utf8");
  };

  const append = (line: string): Promise<void> => {
    pending.push(line);
    if (queuedFlush === null) {
      const next = activeWrite.then(flushBatch);
      activeWrite = next.catch(() => undefined);
      queuedFlush = next;
    }
    return queuedFlush;
  };

  const close = async (): Promise<void> => {
    await activeWrite;
    await handle?.close();
  };

  return { append, close };
};

export const parseBacklog = (text: string, size: number): DeskEvent[] =>
  text
    .split("\n")
    .flatMap((line) => Option.toArray(decodeEventLine(line)))
    .slice(-size);

const legacyCursors = (boardDir: string | null): ReadonlyArray<readonly [string, number]> => {
  const path = boardDir === null ? null : join(boardDir, "cursors.json");
  if (path === null || !existsSync(path)) return [];
  return Object.entries(Schema.decodeUnknownSync(Schema.fromJsonString(Cursors))(readFileSync(path, "utf8")));
};

export const loadBacklog = (logPath: string | null, bufferSize: number) =>
  logPath !== null && existsSync(logPath) ? parseBacklog(readFileSync(logPath, "utf8"), bufferSize) : [];

export const openLog = (logPath: string | null) =>
  logPath === null
    ? Effect.succeed(null)
    : Effect.acquireRelease(
        Effect.sync(() => createLineAppender(logPath)),
        (appender) => Effect.promise(appender.close),
      );

export const openCursors = Effect.fn(function* ({ boardDir, eventLog }: EventBusOptions) {
  const cursors = new Map(legacyCursors(boardDir ?? null));
  if (eventLog === undefined) return { cursors, save: () => undefined };
  for (const [instance, seq] of yield* eventLog.cursors) {
    cursors.set(instance, Math.max(seq, cursors.get(instance) ?? 0));
  }
  let saves: Promise<unknown> = Promise.resolve();
  yield* Effect.addFinalizer(() => Effect.promise(() => saves));
  const save = (instance: InstanceId, seq: number): void => {
    saves = Promise.allSettled([saves, eventLog.saveCursor(instance, seq)]);
  };
  return { cursors, save };
});

export const eventPath = (options: EventBusOptions) =>
  options.eventLog || !options.boardDir ? null : join(options.boardDir, "events.ndjson");
