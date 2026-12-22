import { type Caller, type DeskApiHandlers, type DeskEvent, isEphemeralEvent } from "../../domain/api.ts";
import type { RequestCtx } from "./request-context.ts";
import { headerValue, nonNegativeInt } from "./request-params.ts";
import { textFrame } from "./ws.ts";

export const DEFAULT_HEARTBEAT_MS = 15_000;

const sseFrameCache = new WeakMap<DeskEvent, Buffer>();

const wsFrameCache = new WeakMap<DeskEvent, Buffer>();

// why: an ephemeral event can overtake the saved event whose `seq` it shares, so its id would skip that one on reconnect.
export const formatSseFrame = (event: DeskEvent): Buffer => {
  const cached = sseFrameCache.get(event);
  if (cached !== undefined) return cached;
  const frame = Buffer.from(
    `${event.seq === 0 || isEphemeralEvent(event) ? "" : `id: ${event.seq}\n`}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
    "utf8",
  );
  sseFrameCache.set(event, frame);
  return frame;
};

export const formatWsFrame = (event: DeskEvent): Buffer => {
  const cached = wsFrameCache.get(event);
  if (cached !== undefined) return cached;
  const frame = textFrame(JSON.stringify(event));
  wsFrameCache.set(event, frame);
  return frame;
};

export const streamSince = (ctx: Pick<RequestCtx, "url" | "req">): number =>
  Math.max(nonNegativeInt(ctx.url.searchParams().get("since")), nonNegativeInt(headerValue(ctx.req, "last-event-id")));

interface LiveFeed {
  readonly handlers: Pick<DeskApiHandlers, "subscribeEvents">;
  readonly caller: Caller;
  readonly since: number;
  readonly write: (event: DeskEvent) => void;
  readonly onClose: (listener: () => void) => void;
}

export const pumpEvents = (feed: LiveFeed): Promise<void> =>
  new Promise((done) => {
    const events = feed.handlers
      .subscribeEvents(feed.since, feed.caller, { includeSelf: feed.caller.kind === "human" })
      [Symbol.asyncIterator]();
    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      Promise.resolve(events.return?.()).catch(() => undefined);
      done();
    };
    feed.onClose(stop);
    void (async () => {
      try {
        for (;;) {
          const next = await events.next();
          if (stopped || next.done === true) break;
          feed.write(next.value);
        }
      } catch {
      } finally {
        stop();
      }
    })();
  });
