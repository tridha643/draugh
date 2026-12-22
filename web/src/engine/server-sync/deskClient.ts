import { apiBase, hostSandboxOrigin, websocketUrl, type LiveTransport } from "../../host";
import type {
  Board,
  Card,
  ConnectionStatus,
  Edge,
  Frame,
  Mark,
} from "../../types";
import type { CardKind, Palette } from "../../../../src/domain/board-values";
import type { Bounds } from "../../../../src/domain/geo";
import { DEFAULT_BOARD_SLUG } from "../../../../src/domain/identifiers";
import { toSnapshots, type BoardSnapshot } from "../activity";
import { FALLBACK_BOARD } from "../fallbackBoard";
import type { RegionMark } from "../generate";
import { updateProps, type CardProps, type PropValues } from "../cardProps";
import { isObj } from "../loose";
import { noteSizeWire, noteWire } from "../notes";
import { toTraceSteps, type TraceStep } from "../trace";
import { optionalString, readNumber, readString, toArray } from "./wireFields";
import { parseStreamMessage, STREAM_EVENT_TYPES, type DeskEvent } from "./deskEvents";
import { edgeWire, normalizeBoard, toMark } from "./wireDecode";

export interface SubmitFeedbackRequest {
  readonly markIds?: readonly string[];
  readonly message?: string;
}

export interface Revision {
  readonly rev?: number;
  readonly label: string;
  readonly sha: string;
  readonly at?: string;
}

const env = import.meta.env as Record<string, string | undefined>;
const DENIED_STATUSES: ReadonlySet<number> = new Set([401, 403]);
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(["PUT", "PATCH", "DELETE"]);
const REPLAY_RETRY_MS = 2000;
const OUTBOX_MAX = 200;
const JSON_HEADERS = { "content-type": "application/json" };

export function sandboxOrigin(): string {
  const hostOrigin = hostSandboxOrigin();
  if (hostOrigin) return hostOrigin;
  if (env.VITE_DESK_SANDBOX) return env.VITE_DESK_SANDBOX.replace(/\/+$/, "");
  if (typeof location === "undefined") return "";
  return `${location.protocol}//${location.hostname}:4243`;
}

export function boardPath(path: string, board: string): string {
  if (board === DEFAULT_BOARD_SLUG) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}board=${encodeURIComponent(board)}`;
}

export function cardBoard(card: Pick<Card, "url">): string {
  if (!card.url) return DEFAULT_BOARD_SLUG;
  return URL.parse(card.url, "http://desk.invalid")?.searchParams.get("board") || DEFAULT_BOARD_SLUG;
}

function cardRenderToken(card: Pick<Card, "url">): string | null {
  if (!card.url) return null;
  return URL.parse(card.url, "http://desk.invalid")?.searchParams.get("rt") || null;
}

function isLoopbackCardUrl(url: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(url);
}

function shouldUseBrowserOrigin(cardUrl: string | undefined): boolean {
  const isRemoteBrowser =
    typeof location !== "undefined" &&
    location.hostname !== "127.0.0.1" &&
    location.hostname !== "localhost";
  return isRemoteBrowser && (!cardUrl || isLoopbackCardUrl(cardUrl));
}

export function cardSandboxOrigin(card: Pick<Card, "url">): string {
  const hostOrigin = hostSandboxOrigin();
  if (hostOrigin) return hostOrigin;
  if (!shouldUseBrowserOrigin(card.url) && card.url) {
    const parsed = URL.parse(card.url);
    if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) return parsed.origin;
  }
  return sandboxOrigin();
}

export function cardRawUrl(card: Pick<Card, "id" | "url">, board = cardBoard(card)): string {
  const path = boardPath(`/v1/cards/${encodeURIComponent(card.id)}?raw=1`, board);
  return `${apiBase()}${path}`;
}

export function sandboxUrl(
  card: Pick<Card, "id" | "rev" | "url">,
  palette: Palette,
  revSha?: string,
): string {
  const useBrowserOrigin = shouldUseBrowserOrigin(card.url);
  const fallbackBase = boardPath(
    `${sandboxOrigin()}/s/${encodeURIComponent(card.id)}`,
    cardBoard(card),
  );
  const base = !useBrowserOrigin && card.url ? card.url : fallbackBase;
  const params = new URLSearchParams({ palette, rev: revSha ?? String(card.rev) });
  if (useBrowserOrigin) {
    const rt = cardRenderToken(card);
    if (rt) params.set("rt", rt);
  }
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}${params.toString()}`;
}

export function cardMarkdownUrl(card: Pick<Card, "id" | "url">): string {
  const path = boardPath(`/v1/cards/${encodeURIComponent(card.id)}/markdown`, cardBoard(card));
  return `${apiBase()}${path}`;
}

export function cardPngUrl(card: Pick<Card, "id" | "rev" | "pngUrl" | "url">): string {
  if (card.pngUrl) return card.pngUrl;
  const path = boardPath(
    `/v1/cards/${encodeURIComponent(card.id)}?png=1&rev=${card.rev}`,
    cardBoard(card),
  );
  return `${apiBase()}${path}`;
}

export function oldestFirst(revisions: readonly Revision[]): Revision[] {
  const reversed = revisions.toReversed();
  const allNumbered = reversed.every((revision) => Number.isFinite(revisionNumber(revision)));
  if (!allNumbered) return reversed;
  return reversed.toSorted((left, right) => revisionNumber(left) - revisionNumber(right));
}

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

class UnreachableError extends Error {}
class DeniedError extends Error {}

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

interface OwedWrite {
  readonly path: string;
  readonly method: string;
  readonly body: string | undefined;
  readonly settle: (output: unknown) => void;
}

interface FrameWrite {
  body: Record<string, unknown>;
  readonly start: () => Promise<unknown>;
  sending: Promise<unknown> | null;
  done: Promise<unknown>;
}

export class DeskClient {
  online = false;
  private denied = false;
  readonly = false;
  onPending: ((count: number) => void) | null = null;
  private readonly owed: OwedWrite[] = [];
  private replaying = false;
  private replayTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly sent = new Map<string, number>();
  private writeSeq = 0;
  private readonly writes = new Set<Promise<unknown>>();
  private readonly cardWrites = new Set<Promise<unknown>>();
  cardWriteCount = 0;
  private readonly frameWrites = new Map<string, FrameWrite>();
  private readonly waitingFrames = new Set<FrameWrite>();
  private readonly noteUpdates = new Map<string, Promise<unknown>>();

  constructor(
    private readonly base = apiBase(),
    readonly board = DEFAULT_BOARD_SLUG,
  ) {}

  async loadBoard(signal?: AbortSignal): Promise<{
    board: Board;
    palette: Palette | null;
    live: boolean;
    readonly: boolean;
  }> {
    try {
      const raw = await this.json("/v1/board", { signal });
      signal?.throwIfAborted();
      const { board, palette } = normalizeBoard(raw);
      this.online = true;
      this.denied = false;
      this.readonly = this.readonly || (isObj(raw) && raw.readonly === true);
      return { board, palette, live: true, readonly: this.readonly };
    } catch (error) {
      this.denied = error instanceof DeniedError;
      return { board: FALLBACK_BOARD, palette: null, live: false, readonly: this.readonly };
    }
  }

  async replay(): Promise<void> {
    if (this.replaying) return;
    this.replaying = true;
    if (this.replayTimer !== null) clearTimeout(this.replayTimer);
    this.replayTimer = null;
    try {
      for (let next = this.owed[0]; next !== undefined; next = this.owed[0]) {
        let output: unknown = null;
        try {
          output = await this.json(next.path, { method: next.method, body: next.body });
        } catch (error) {
          if (error instanceof UnreachableError) return;
        }
        this.owed.shift();
        this.onPending?.(this.owed.length);
        next.settle(output);
      }
    } finally {
      this.replaying = false;
      if (this.owed.length > 0) this.scheduleReplay();
    }
  }

  patchFrame(card: Card, zIndex: number, geomChanged = true): Promise<unknown> {
    const { x, y, w, h, heightMode } = card.frame;
    let body: Record<string, unknown> = { zIndex };
    if (geomChanged) {
      body = heightMode ? { x, y, w, h, zIndex, heightMode } : { x, y, w, h, zIndex };
    }
    return this.sendFrame(card.id, body, true);
  }

  patchAutoFitHeight(cardId: string, height: number, keepalive = false): Promise<unknown> {
    return this.sendFrame(cardId, { h: height, reason: "autofit" }, keepalive);
  }

  async saveCanvas(body: string, keepalive = false): Promise<boolean> {
    return (await this.sendRaw("/v1/board/canvas", "PUT", body, keepalive)) !== null;
  }

  async patchIncomingEdges(toCardId: string, edges: readonly Edge[]): Promise<boolean> {
    const wire = edges.filter((edge) => edge.to === toCardId).map(edgeWire);
    return (await this.sendFrame(toCardId, { edges: wire }, true)) !== null;
  }

  async postRegionMark(mark: RegionMark): Promise<string | null> {
    const saved = await this.send("/v1/marks", "POST", mark, { "Idempotency-Key": createIdempotencyKey() });
    return isObj(saved) && typeof saved.id === "string" ? saved.id : null;
  }

  async createCard(
    id: string,
    body: { kind: CardKind; title: string; content: string; frame: Frame },
    zIndex: number,
  ): Promise<boolean> {
    const idempotencyKey = createIdempotencyKey();
    const payload = { ...body, frame: { ...body.frame, zIndex }, idempotencyKey };
    const result = await this.send(`/v1/cards/${encodeURIComponent(id)}`, "PUT", payload, {
      "If-None-Match": "*",
      "Idempotency-Key": idempotencyKey,
    });
    return result !== null;
  }

  async applyCardProps(card: Card, spec: CardProps, values: PropValues): Promise<boolean> {
    if (this.readonly || !this.online) return false;
    const path = `/v1/cards/${encodeURIComponent(card.id)}`;
    const current = await this.send(path + "?raw=1", "GET");
    if (!isObj(current) || current.kind !== "html" || current.rev !== card.rev ||
        typeof current.content !== "string" || typeof current.baseVersion !== "string") return false;
    const content = updateProps(current.content, spec, values);
    if (content === null) return false;
    const result = await this.send(path, "PUT", { kind: "html", content }, {
      "If-Match": current.baseVersion, "Idempotency-Key": createIdempotencyKey(),
    });
    return result !== null;
  }

  async forkCard(id: string): Promise<string | null> {
    const output = await this.send(`/v1/cards/${encodeURIComponent(id)}/fork`, "POST", {
      idempotencyKey: createIdempotencyKey(),
    });
    return isObj(output) && typeof output.id === "string" ? output.id : null;
  }

  async uploadAsset(file: Blob, mimeType?: string): Promise<string | null> {
    if (!this.online || this.readonly) return null;
    try {
      const response = await fetch(`${this.base}/v1/assets`, {
        method: "POST",
        body: file,
        headers: { "content-type": mimeType ?? file.type },
      });
      const output: unknown = response.ok ? await response.json() : null;
      return isObj(output) && typeof output.url === "string" ? `${this.base}${output.url}` : null;
    } catch {
      return null;
    }
  }

  async postNote(mark: Mark, frame: Bounds | null, keepalive = false): Promise<Mark | null> {
    const note = mark.note;
    if (!note) return null;
    const size = noteSizeWire(note);
    const body = {
      text: note.text,
      ...(note.tone ? { tone: note.tone } : {}),
      ...(size ? { noteSize: size } : {}),
      ...noteWire(mark, frame),
      strokes: [],
      shapes: [],
    };
    const response = await this.send(
      "/v1/marks",
      "POST",
      body,
      { "Idempotency-Key": mark.id },
      keepalive,
    );
    return toMark(response);
  }

  async updateNote(mark: Mark, frame: Bounds | null, keepalive = false): Promise<boolean> {
    const note = mark.note;
    if (!note) return false;
    const body = {
      text: note.text,
      tone: note.tone ?? "default",
      noteSize: noteSizeWire(note),
      ...noteWire(mark, frame),
    };
    const update = () => this.send(`/v1/marks/${encodeURIComponent(mark.id)}`, "PATCH", body, undefined, keepalive);
    const previous = this.noteUpdates.get(mark.id);
    const pending = previous ? previous.then(update) : update();
    this.noteUpdates.set(mark.id, pending);
    const response = await pending;
    if (this.noteUpdates.get(mark.id) === pending) this.noteUpdates.delete(mark.id);
    return response !== null;
  }

  async boardHistory(limit = 40): Promise<BoardSnapshot[] | null> {
    const output = await this.send(`/v1/board/history?limit=${limit}`, "GET");
    return isObj(output) ? toSnapshots(output.snapshots) : null;
  }

  async trace(limit = 500): Promise<TraceStep[] | null> {
    const output = await this.send(`/v1/trace?limit=${limit}`, "GET");
    return isObj(output) ? toTraceSteps(output.steps) : null;
  }

  async restoreBoard(targetSha: string): Promise<{ readonly sha: string; readonly seq: number } | null> {
    while (this.writes.size || this.noteUpdates.size) {
      const results = await Promise.all([...this.writes, ...this.noteUpdates.values()]);
      if (results.includes(null)) return null;
    }
    const output = await this.send("/v1/board/restore", "POST", { targetSha });
    if (!isObj(output) || typeof output.sha !== "string") return null;
    return { sha: output.sha, seq: readNumber(output.seq, 0) };
  }

  async resolveMark(id: string): Promise<boolean> {
    const response = await this.send(
      `/v1/marks/${encodeURIComponent(id)}/resolve`,
      "POST",
      undefined,
      undefined,
      true,
    );
    return response !== null;
  }

  async reviewStatus(seq: number) {
    const result = await this.send(`/v1/feedback/status?seq=${seq}`, "GET");
    const status = isObj(result) ? result.status : null;
    return status === "read" || status === "accepted" || status === "saved" || status === "checking" || status === "blocked" ? status : null;
  }

  private pendingReview?: { fingerprint: string; key: string };

  async submitFeedback(
    request: SubmitFeedbackRequest = {},
    revision?: string,
  ): Promise<{
    readonly seq: number;
    readonly submittedAt: string;
    readonly markIds: readonly string[];
    readonly count: number;
  } | null> {
    const fingerprint = JSON.stringify([request, revision]);
    if (this.pendingReview?.fingerprint !== fingerprint) {
      this.pendingReview = { fingerprint, key: createIdempotencyKey() };
    }
    const pending = this.pendingReview;
    const output = await this.send("/v1/feedback/submit", "POST", request, { "Idempotency-Key": pending.key });
    if (!isObj(output) || typeof output.submittedAt !== "string") return null;
    if (this.pendingReview === pending) this.pendingReview = undefined;
    const markIds = toArray(output.markIds).filter((id): id is string => typeof id === "string");
    return {
      seq: readNumber(output.seq, 0),
      submittedAt: output.submittedAt,
      markIds,
      count: markIds.length,
    };
  }

  async ingestX(url: string): Promise<string[] | null> {
    const output = await this.send("/v1/ingest/x", "POST", {
      refs: [url],
      idempotencyKey: createIdempotencyKey(),
    });
    if (!isObj(output)) return null;
    return toArray(output.cards).flatMap((card) =>
      isObj(card) && typeof card.id === "string" ? [card.id] : [],
    );
  }

  async deleteCard(id: string): Promise<boolean> {
    const response = await this.send(
      `/v1/cards/${encodeURIComponent(id)}`,
      "DELETE",
      undefined,
      undefined,
      true,
    );
    return response !== null;
  }

  setPalette(palette: Palette): Promise<unknown> {
    return this.send("/v1/board/palette", "PUT", { palette }, undefined, true);
  }

  cardPermalink(card: Pick<Card, "id" | "url">): string {
    const base = new URL(this.base || "/", location.href);
    const path = boardPath(`/p/${encodeURIComponent(card.id)}`, card.url ? cardBoard(card) : this.board);
    return base.origin + base.pathname.replace(/\/+$/, "") + path;
  }

  async cardMarkdown(card: Pick<Card, "id" | "url">): Promise<string> {
    const response = await fetch(cardMarkdownUrl(card));
    if (!response.ok) throw new Error(`markdown export → ${response.status}`);
    return response.text();
  }

  async revertCard(cardId: string, targetSha: string): Promise<boolean> {
    const response = await this.send("/v1/cards/revert", "POST", {
      cardId,
      targetSha,
      idempotencyKey: createIdempotencyKey(),
    });
    return response !== null;
  }

  async cardHistory(card: Card): Promise<Revision[]> {
    const raw = this.online
      ? await this.send(`/v1/cards/${encodeURIComponent(card.id)}/history`, "GET")
      : null;
    const list = isObj(raw) ? toArray(raw.revisions ?? raw.history) : toArray(raw);
    const revisions = list.filter(isObj).map((entry, index) => ({
      rev: typeof entry.rev === "number" && Number.isSafeInteger(entry.rev) && entry.rev > 0 ? entry.rev : undefined,
      label: readString(entry.label, `v${list.length - index}`),
      sha: readString(entry.sha ?? entry.commit, String(index + 1)),
      at: optionalString(entry.at ?? entry.timestamp),
    }));
    if (revisions.length > 0) return oldestFirst(revisions);
    return Array.from({ length: Math.max(1, card.rev) }, (_, index) => ({
      label: `v${index + 1}`,
      sha: String(index + 1),
    }));
  }

  subscribe(
    since: number,
    onEvent: (event: DeskEvent) => void,
    onStatus: (status: ConnectionStatus) => void,
    onReconnect?: () => void,
    transport: LiveTransport = "sse",
  ): () => void {
    const feed: LiveFeed = { since, onEvent, onStatus, onReconnect };
    if (transport === "ws") return this.subscribeSocket(feed);
    if (typeof EventSource === "undefined") return this.noLiveFeed(onStatus);
    return this.liveFeed({ ...feed, syncFirstOpen: true }, (fromSeq, link) => {
      const eventSource = new EventSource(
        `${this.base}${boardPath(`/v1/stream?since=${fromSeq}`, this.board)}`,
      );
      const handleMessage = (message: MessageEvent<string>): void =>
        link.message(message.type, message.data, message.lastEventId);
      eventSource.onopen = link.opened;
      eventSource.onerror = () => link.lost(eventSource.readyState === EventSource.CLOSED);
      eventSource.onmessage = handleMessage;
      for (const eventType of STREAM_EVENT_TYPES) {
        eventSource.addEventListener(eventType, handleMessage);
      }
      return eventSource;
    });
  }

  private sendFrame(cardId: string, body: Record<string, unknown>, keepalive: boolean): Promise<unknown> {
    const path = `/v1/cards/${encodeURIComponent(cardId)}/frame`;
    const last = this.frameWrites.get(cardId);
    if (last?.sending === null && Object.keys(last.body).every((field) => field in body)) {
      last.body = body;
      return last.done;
    }
    const start = (): Promise<unknown> => {
      this.waitingFrames.delete(write);
      write.sending ??= this.send(path, "PATCH", write.body, undefined, keepalive);
      return write.sending;
    };
    const write: FrameWrite = { body, start, sending: null, done: Promise.resolve() };
    const waits = last && !(last.sending && this.owed.some((owed) => owed.path === path));
    if (waits) this.waitingFrames.add(write);
    write.done = waits ? last.done.then(start) : start();
    this.frameWrites.set(cardId, write);
    this.trackCardWrite(write.done);
    void write.done.finally(() => {
      if (this.frameWrites.get(cardId) === write) this.frameWrites.delete(cardId);
    });
    return write.done;
  }

  flushFrames(): void {
    for (const write of this.waitingFrames) void write.start();
  }

  private trackCardWrite(pending: Promise<unknown>): void {
    for (const writes of [this.writes, this.cardWrites]) {
      writes.add(pending);
      void pending.finally(() => writes.delete(pending));
    }
  }

  private async json(path: string, init?: RequestInit): Promise<unknown> {
    const url = `${this.base}${boardPath(path, this.board)}`;
    const method = init?.method ?? "GET";
    const response = await fetch(url, {
      ...init,
      headers: { ...JSON_HEADERS, ...init?.headers },
    }).catch(() => {
      throw new UnreachableError(`${method} ${path}`);
    });
    if (response.status === 401) window.dispatchEvent(new Event("draugh:unauthorized"));
    if (GATEWAY_STATUSES.has(response.status)) {
      throw new UnreachableError(`${method} ${path} → ${response.status}`);
    }
    if (DENIED_STATUSES.has(response.status)) throw new DeniedError(`${method} ${path} → ${response.status}`);
    if (!response.ok) throw new Error(`${method} ${path} → ${response.status}`);
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : null;
  }

  private send(
    path: string,
    method: string,
    body?: unknown,
    headers?: Record<string, string>,
    keepalive = false,
  ): Promise<unknown> {
    const serializedBody = body === undefined ? undefined : JSON.stringify(body);
    return this.sendRaw(path, method, serializedBody, keepalive, headers);
  }

  private sendRaw(path: string, method: string, body: string | undefined, keepalive: boolean, headers?: Record<string, string>): Promise<unknown> {
    const pending = this.performRequest(path, method, body, keepalive, headers);
    if (method !== "GET") {
      this.writes.add(pending);
      void pending.finally(() => this.writes.delete(pending));
      if (path.startsWith("/v1/cards/")) {
        this.cardWriteCount += 1;
        this.trackCardWrite(pending);
      }
    }
    return pending;
  }

  async cardWritesSettled(): Promise<void> {
    while (this.cardWrites.size > 0) await Promise.all(this.cardWrites);
  }

  private async performRequest(
    path: string,
    method: string,
    body: string | undefined,
    keepalive: boolean,
    headers?: Record<string, string>,
  ): Promise<unknown> {
    if (!this.online || (this.readonly && method !== "GET")) return null;
    const request = { method, body, headers, ...(keepalive ? { keepalive } : {}) };
    const isConditionalOrKeyed = headers !== undefined;
    const replayable = !isConditionalOrKeyed && IDEMPOTENT_METHODS.has(method);
    return replayable ? this.performReplayable(path, request) : this.json(path, request).catch(() => null);
  }

  private async performReplayable(path: string, request: { method: string; body: string | undefined; keepalive?: boolean }): Promise<unknown> {
    const { method, body } = request;
    const resourceKey = `${method} ${path}`;
    const seq = ++this.writeSeq;
    this.sent.set(resourceKey, seq);
    if (this.owed.length > 0) return this.enqueueOutbox(path, method, body);
    try {
      return await this.json(path, request);
    } catch (error) {
      const isLatestOutage = error instanceof UnreachableError && this.sent.get(resourceKey) === seq;
      return isLatestOutage ? this.enqueueOutbox(path, method, body) : null;
    }
  }

  private enqueueOutbox(
    path: string,
    method: string,
    body: string | undefined,
  ): Promise<unknown> {
    if (this.owed.length >= OUTBOX_MAX) return Promise.resolve(null);
    return new Promise((settle) => {
      this.owed.push({ path, method, body, settle });
      this.onPending?.(this.owed.length);
      this.scheduleReplay();
    });
  }

  private scheduleReplay(): void {
    if (this.replaying || this.replayTimer !== null) return;
    this.replayTimer = setTimeout(() => {
      this.replayTimer = null;
      void this.replay();
    }, REPLAY_RETRY_MS);
  }

  private subscribeSocket(feed: LiveFeed): () => void {
    if (typeof WebSocket === "undefined") return this.noLiveFeed(feed.onStatus);
    return this.liveFeed({ ...feed, syncFirstOpen: false }, (fromSeq, link) => {
      const socket = new WebSocket(websocketUrl(boardPath(`/v1/ws?since=${fromSeq}`, this.board)));
      socket.onopen = link.opened;
      socket.onmessage = (message: MessageEvent) => link.message("message", String(message.data), "");
      socket.onclose = () => link.lost(true);
      return socket;
    });
  }

  private noLiveFeed(onStatus: (status: ConnectionStatus) => void): () => void {
    onStatus(linkStatus("connecting", this.online ? "open" : "drop", this.online, this.denied));
    return () => undefined;
  }

  private liveFeed(
    feed: LiveFeed & { readonly syncFirstOpen: boolean },
    openConnection: (since: number, link: LiveLink) => { close(): void },
  ): () => void {
    let activeSource: { close(): void } | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = 1000;
    let lastSeq = feed.since;
    let openedOnce = false;
    let needsSync = feed.syncFirstOpen && !this.online;
    let disposed = false;
    let status: ConnectionStatus = "connecting";

    const reportStatus = (signal: "open" | "drop"): void => {
      status = linkStatus(status, signal, this.online, this.denied);
      feed.onStatus(status);
    };

    const connect = (): void => {
      if (disposed) return;
      retryTimer = null;
      const isStale = (): boolean => disposed || activeSource !== currentConnection;
      const currentConnection = openConnection(lastSeq, {
        opened: () => {
          if (isStale()) return;
          this.online = true;
          retryDelayMs = 1000;
          reportStatus("open");
          const shouldResync = openedOnce || needsSync;
          openedOnce = true;
          needsSync = false;
          const runSync = (): void => {
            if (shouldResync && !isStale()) feed.onReconnect?.();
          };
          if (this.owed.length === 0) runSync();
          else void this.replay().then(runSync);
        },
        message: (type, data, lastEventId) => {
          const event = parseStreamMessage(type, data, lastEventId);
          if (!event) return;
          if (event.seq > lastSeq) lastSeq = event.seq;
          feed.onEvent(event);
        },
        lost: (closedForGood) => {
          if (isStale()) return;
          needsSync = feed.syncFirstOpen;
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
}

function revisionNumber(revision: Revision): number {
  return Number(/\d+/.exec(revision.label)?.[0] ?? Number.NaN);
}

function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random()}`;
}
