import { websocketUrl, type LiveTransport } from "../../host";
import type { ConnectionStatus } from "../../types";
import { boardPath } from "./cardUrls";
import { parseStreamMessage, STREAM_EVENT_TYPES, type DeskEvent } from "./deskEvents";

export function linkStatus(
  previous: ConnectionStatus,
  signal: "open" | "drop",
  boardLoaded: boolean,
  denied = false,
): ConnectionStatus {
  if (signal === "open") return "live";
  const wasReachable = previous === "live" || previous === "reconnecting" || boardLoaded;
  if (wasReachable) return "reconnecting";
  return denied ? "denied" : "offline";
}

interface LiveFeed {
  readonly since: number;
  readonly onEvent: (event: DeskEvent) => void;
  readonly onStatus: (status: ConnectionStatus) => void;
  readonly onReconnect?: () => void;
}

interface LiveLink {
  readonly opened: () => void;
  readonly message: (type: string, data: string, lastEventId: string) => void;
  readonly lost: (closedForGood: boolean) => void;
}

interface FeedClient {
  readonly base: string;
  readonly board: string;
  readonly isOnline: () => boolean;
  readonly isDenied: () => boolean;
  readonly markOnline: () => void;
  readonly afterOwedWrites: (run: () => void) => void;
}

interface Connection {
  close(): void;
}

export function openLiveFeed(transport: LiveTransport, feed: LiveFeed, client: FeedClient): () => void {
  if (transport === "ws") {
    if (typeof WebSocket === "undefined") return reportNoFeed(feed, client);
    return keepConnected(feed, client, false, (since, link) => openSocket(client, since, link));
  }
  if (typeof EventSource === "undefined") return reportNoFeed(feed, client);
  return keepConnected(feed, client, true, (since, link) => openEventStream(client, since, link));
}

function openSocket(client: FeedClient, since: number, link: LiveLink): Connection {
  const socket = new WebSocket(websocketUrl(boardPath(`/v1/ws?since=${since}`, client.board)));
  socket.onopen = link.opened;
  socket.onmessage = (message: MessageEvent) => link.message("message", String(message.data), "");
  socket.onclose = () => link.lost(true);
  return socket;
}

function openEventStream(client: FeedClient, since: number, link: LiveLink): Connection {
  const eventSource = new EventSource(`${client.base}${boardPath(`/v1/stream?since=${since}`, client.board)}`);
  const handleMessage = (message: MessageEvent<string>): void =>
    link.message(message.type, message.data, message.lastEventId);
  eventSource.onopen = link.opened;
  eventSource.onerror = () => link.lost(eventSource.readyState === EventSource.CLOSED);
  eventSource.onmessage = handleMessage;
  for (const eventType of STREAM_EVENT_TYPES) {
    eventSource.addEventListener(eventType, handleMessage);
  }
  return eventSource;
}

function reportNoFeed(feed: LiveFeed, client: FeedClient): () => void {
  feed.onStatus(linkStatus("connecting", client.isOnline() ? "open" : "drop", client.isOnline(), client.isDenied()));
  return () => undefined;
}

function keepConnected(
  feed: LiveFeed,
  client: FeedClient,
  syncFirstOpen: boolean,
  openConnection: (since: number, link: LiveLink) => Connection,
): () => void {
  let activeSource: Connection | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelayMs = 1000;
  let lastSeq = feed.since;
  let openedOnce = false;
  let needsSync = syncFirstOpen && !client.isOnline();
  let disposed = false;
  let status: ConnectionStatus = "connecting";

  const reportStatus = (signal: "open" | "drop"): void => {
    status = linkStatus(status, signal, client.isOnline(), client.isDenied());
    feed.onStatus(status);
  };

  const connect = (): void => {
    if (disposed) return;
    retryTimer = null;
    const isStale = (): boolean => disposed || activeSource !== currentConnection;
    const currentConnection = openConnection(lastSeq, {
      opened: () => {
        if (isStale()) return;
        client.markOnline();
        retryDelayMs = 1000;
        reportStatus("open");
        const shouldResync = openedOnce || needsSync;
        openedOnce = true;
        needsSync = false;
        const runSync = (): void => {
          if (shouldResync && !isStale()) feed.onReconnect?.();
        };
        client.afterOwedWrites(runSync);
      },
      message: (type, data, lastEventId) => {
        const event = parseStreamMessage(type, data, lastEventId);
        if (!event) return;
        if (event.seq > lastSeq) lastSeq = event.seq;
        feed.onEvent(event);
      },
      lost: (closedForGood) => {
        if (isStale()) return;
        needsSync = syncFirstOpen;
        reportStatus("drop");
        if (!closedForGood) return;
        currentConnection.close();
        activeSource = null;
        const delay = retryDelayMs;
        retryDelayMs = Math.min(retryDelayMs * 2, 5000);
        retryTimer = setTimeout(connect, delay);
      },
    });
    activeSource = currentConnection;
  };

  const handleOffline = (): void => {
    if (status === "live") reportStatus("drop");
  };
  const handleOnline = (): void => {
    if (retryTimer === null) return;
    clearTimeout(retryTimer);
    connect();
  };
  const page = typeof window === "undefined" ? null : window;
  page?.addEventListener("offline", handleOffline);
  page?.addEventListener("online", handleOnline);

  feed.onStatus(status);
  connect();
  return () => {
    disposed = true;
    page?.removeEventListener("offline", handleOffline);
    page?.removeEventListener("online", handleOnline);
    if (retryTimer !== null) clearTimeout(retryTimer);
    activeSource?.close();
    activeSource = null;
  };
}
