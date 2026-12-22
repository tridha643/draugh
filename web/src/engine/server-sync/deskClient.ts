import { apiBase, type LiveTransport } from "../../host";
import type { Board, Card, ConnectionStatus, Edge, Frame, Mark } from "../../types";
import type { CardKind, Palette } from "../../../../src/domain/board-values";
import type { Bounds } from "../../../../src/domain/geo";
import { DEFAULT_BOARD_SLUG } from "../../../../src/domain/identifiers";
import { toSnapshots, type BoardSnapshot } from "../activity";
import { FALLBACK_BOARD } from "../fallbackBoard";
import type { RegionMark } from "../generate";
import { updateProps, type CardProps, type PropValues } from "../cardProps";
import { isObj } from "../loose";
import { noteSizeWire, noteWire } from "../noteWire";
import { toTraceSteps, type TraceStep } from "../trace";
import { readNumber, toArray } from "./wireFields";
import type { DeskEvent } from "./deskEvents";
import { edgeWire } from "./edgeDecode";
import { normalizeBoard } from "./boardDecode";
import { toMark } from "./markDecode";
import { type Revision, numberedRevisions, oldestFirst, toRevisions } from "./cardRevisions";
import { boardPath, cardBoard, cardMarkdownUrl } from "./cardUrls";
import { createIdempotencyKey, DeniedError, requestJson, UnreachableError } from "./deskRequest";
import { openLiveFeed } from "./liveFeed";

export interface SubmitFeedbackRequest {
  readonly markIds?: readonly string[];
  readonly message?: string;
}

const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(["PUT", "PATCH", "DELETE"]);
const REPLAY_RETRY_MS = 2000;
const OUTBOX_MAX = 200;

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
    const revisions = toRevisions(raw);
    return revisions.length > 0 ? oldestFirst(revisions) : numberedRevisions(card.rev);
  }

  subscribe(
    since: number,
    onEvent: (event: DeskEvent) => void,
    onStatus: (status: ConnectionStatus) => void,
    onReconnect?: () => void,
    transport: LiveTransport = "sse",
  ): () => void {
    return openLiveFeed(transport, { since, onEvent, onStatus, onReconnect }, {
      base: this.base,
      board: this.board,
      isOnline: () => this.online,
      isDenied: () => this.denied,
      markOnline: () => {
        this.online = true;
      },
      afterOwedWrites: (run) => {
        if (this.owed.length === 0) run();
        else void this.replay().then(run);
      },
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

  private json(path: string, init?: RequestInit): Promise<unknown> {
    return requestJson(`${this.base}${boardPath(path, this.board)}`, path, init);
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
}
