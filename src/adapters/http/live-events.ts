import { type Caller, type DeskApiHandlers, type DeskEvent, isEphemeralEvent } from "../../domain/api.ts";
import type { RequestCtx } from "./request-context.ts";
import { headerValue, nonNegativeInt } from "./request-params.ts";
import { textFrame } from "./ws.ts";

export const DEFAULT_HEARTBEAT_MS = 15_000;

const sseFrameCache = new WeakMap<DeskEvent, Buffer>();

const wsFrameCache = new WeakMap<DeskEvent, Buffer>();

/**
 * Only saved events carry an `id:`. An ephemeral event can overtake the saved event whose `seq` it shares, so it must
 * never move a client's `Last-Event-ID`. Neither may `workspace.updated`, whose `seq` is 0.
 */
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

/** Shared RFC 6455 text frame for one broadcast event, serialized once across every WS subscriber. */
export const formatWsFrame = (event: DeskEvent): Buffer => {
  const cached = wsFrameCache.get(event);
  if (cached !== undefined) return cached;
  const frame = textFrame(JSON.stringify(event));
  wsFrameCache.set(event, frame);
  return frame;
};

/** `Last-Event-ID` (set by EventSource on reconnect) wins over a stale `?since=` when it is newer. */
export const streamSince = (ctx: Pick<RequestCtx, "url" | "req">): number => {
  const querySince = ctx.url.rawQuery === "" ? null : ctx.url.searchParams().get("since");
  return Math.max(nonNegativeInt(querySince), nonNegativeInt(headerValue(ctx.req, "last-event-id")));
};

/** One live feed (SSE or WebSocket): what it subscribes to and how it writes each event. */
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
        // Stream errored; finally closes the subscription.
      } finally {
        stop();
      }
    })();
  });
