import { apiBase, type LiveTransport } from "../../host";
import type { Board, Card, ConnectionStatus, Edge, Frame, Mark } from "../../types";
import type { CardKind, Palette } from "../../../../src/domain/board-values";
import type { Bounds } from "../../../../src/domain/geo";
import { DEFAULT_BOARD_SLUG } from "../../../../src/domain/identifiers";
import type { BoardSnapshot } from "../activity";
import { loadSampleBoard } from "../sampleBoard";
import type { RegionMark } from "../generate";
import type { CardProps, PropValues } from "../../../../src/domain/card-props";
import type { PropView } from "../propView";
import { isObj } from "../loose";
import type { TraceStep } from "../trace";
import { readNumber } from "./wireFields";
import { edgeWire } from "./edgeDecode";
import type { DeskEvent } from "./deskEvents";
import { normalizeBoard } from "./boardDecode";
import { type Revision, revisionHistory } from "./cardRevisions";
import { boardPath, cardApiPath, cardMarkdownUrl, cardPermalink } from "./cardUrls";
import { createIdempotencyKey, DeniedError, requestJson, uploadBoardAsset } from "./deskRequest";
import { LayoutJournal } from "./layoutJournal";
import { WriteOutbox } from "./writeOutbox";
import { FrameWriteQueue } from "./frameWriteQueue";
import { openLiveFeed } from "./liveFeed";
import type { CardTextChange } from "./cardText";
import { CardPropsWriter } from "./cardPropsWriter";
import { NoteWriteQueue } from "./noteWriteQueue";
import { ReviewSubmitter } from "./reviewSubmitter";

export interface SubmitFeedbackRequest {
  readonly markIds?: readonly string[];
  readonly message?: string;
}

function savedId(output: unknown): string | null {
  return isObj(output) && typeof output.id === "string" ? output.id : null;
}

export class DeskClient {
  readonly layout = new LayoutJournal();
  online = false;
  #denied = false;
  readonly = false;
  onPending: ((count: number) => void) | null = null;
  readonly #outbox = new WriteOutbox(
    (path, init) => this.#json(path, init),
    (method) => this.#mayRequest(method),
    (count) => this.onPending?.(count),
  );
  readonly #frames = new FrameWriteQueue(this.#outbox);
  readonly #notes = new NoteWriteQueue(this.#outbox);
  readonly #props = new CardPropsWriter(this.#outbox);
  readonly #reviews = new ReviewSubmitter(this.#outbox);

  constructor(
    readonly base = apiBase(),
    readonly board = DEFAULT_BOARD_SLUG,
  ) {}

  async loadBoard(signal?: AbortSignal): Promise<{
    board: Board;
    palette: Palette | null;
    live: boolean;
    readonly: boolean;
  }> {
    try {
      let owner: string | null = null;
      const raw = await this.#json("/v1/board", { signal }, (response) => {
        owner = response.headers?.get("X-Draugh-Layout-Owner") ?? null;
      });
      signal?.throwIfAborted();
      const { board, palette } = normalizeBoard(raw);
      this.readonly ||= isObj(raw) && raw.readonly === true;
      this.layout.open(this.base, this.board, this.readonly ? null : owner, board.seq);
      this.readonly ||= this.layout.retired;
      await this.layout.observe(board, raw, signal);
      signal?.throwIfAborted();
      this.online = true;
      this.#denied = false;
      return { board, palette, live: true, readonly: this.readonly };
    } catch (error) {
      this.#denied = error instanceof DeniedError;
      return { board: await loadSampleBoard(), palette: null, live: false, readonly: this.readonly };
    }
  }

  replay(): Promise<void> {
    return this.#outbox.replay();
  }

  patchFrame(card: Card, zIndex: number, geomChanged = true): Promise<unknown> {
    const { x, y, w, h, heightMode } = card.frame;
    const frame = geomChanged ? { x, y, w, h, ...(heightMode ? { heightMode } : {}) } : undefined;
    const sent = this.#frames.sendFrame(card.id, { ...frame, zIndex, layoutGuard: this.layout.guard }, true);
    if (this.online && !this.readonly) this.layout.frame(card.id, zIndex, frame, sent);
    return sent;
  }

  patchAutoFitHeight(cardId: string, height: number, keepalive = false): Promise<unknown> {
    return this.#frames.sendFrame(cardId, { h: height, reason: "autofit" }, keepalive);
  }

  async patchIncomingEdges(toCardId: string, edges: readonly Edge[]): Promise<boolean> {
    const wire = edges.filter((edge) => edge.to === toCardId).map(edgeWire);
    return (await this.#frames.sendFrame(toCardId, { edges: wire }, true)) !== null;
  }

  async saveCanvas(body: string, keepalive = false): Promise<boolean> {
    const reply = await this.#outbox.sendRaw("/v1/board/canvas", "PUT", body, keepalive);
    return this.layout.guard ? this.layout.acknowledge(reply) : reply !== null;
  }

  async postRegionMark(mark: RegionMark): Promise<string | null> {
    const saved = await this.#outbox.send("/v1/marks", "POST", mark, { "Idempotency-Key": createIdempotencyKey() });
    return savedId(saved);
  }

  async createCard(
    id: string,
    body: { kind: CardKind; title: string; content: string; frame: Frame },
    zIndex: number,
  ): Promise<boolean> {
    const idempotencyKey = createIdempotencyKey();
    const payload = { ...body, frame: { ...body.frame, zIndex }, idempotencyKey };
    const result = await this.#outbox.send(cardApiPath(id), "PUT", payload, {
      "If-None-Match": "*",
      "Idempotency-Key": idempotencyKey,
    });
    return result !== null;
  }

  async readCardText(card: Card) {
    if (!this.#mayRequest("PUT") || card.kind !== "html" || card.component || card.srcdoc) return null;
    return (await import("./cardText")).readCardText(this.#outbox, card);
  }

  async writeCardText(change: CardTextChange) {
    return (await import("./cardText")).writeCardText(this.#outbox, change);
  }

  applyCardProps(card: Card, spec: CardProps, values: PropValues): Promise<boolean> {
    return this.#mayRequest("PUT") ? this.#props.apply(card, spec, values) : Promise.resolve(false);
  }

  detachInstance(card: Card, component: NonNullable<CardProps["component"]>, values: PropValues): Promise<boolean> {
    return this.#mayRequest("PUT") ? this.#props.detach(card, component, values) : Promise.resolve(false);
  }

  async forkCard(id: string): Promise<string | null> {
    const output = await this.#outbox.send(`${cardApiPath(id)}/fork`, "POST", {
      idempotencyKey: createIdempotencyKey(),
    });
    return savedId(output);
  }

  uploadAsset(file: Blob, mimeType = file.type): Promise<string | null> {
    return this.#mayRequest("POST") ? uploadBoardAsset(this.base, file, mimeType) : Promise.resolve(null);
  }

  postNote(mark: Mark, frame: Bounds | null, keepalive = false, view?: PropView): Promise<Mark | null> {
    return this.#notes.postNote(mark, frame, keepalive, view);
  }

  updateNote(mark: Mark, frame: Bounds | null, keepalive = false): Promise<boolean> {
    return this.#notes.updateNote(mark, frame, keepalive);
  }

  async boardHistory(limit = 40): Promise<BoardSnapshot[] | null> {
    const output = await this.#outbox.send(`/v1/board/history?limit=${limit}`, "GET");
    if (!isObj(output)) return null;
    const { toSnapshots } = await import("../activity");
    return toSnapshots(output.snapshots);
  }

  async trace(limit = 500): Promise<TraceStep[] | null> {
    const output = await this.#outbox.send(`/v1/trace?limit=${limit}`, "GET");
    if (!isObj(output)) return null;
    const { toTraceSteps } = await import("../trace");
    return toTraceSteps(output.steps);
  }

  async restoreBoard(targetSha: string): Promise<{ readonly sha: string; readonly seq: number } | null> {
    while (this.#notes.unsettledWrites().length > 0) {
      const results = await Promise.all(this.#notes.unsettledWrites());
      if (results.includes(null)) return null;
    }
    const output = await this.#outbox.send("/v1/board/restore", "POST", { targetSha });
    if (!isObj(output) || typeof output.sha !== "string") return null;
    return { sha: output.sha, seq: readNumber(output.seq, 0) };
  }

  async resolveMark(id: string): Promise<boolean> {
    const response = await this.#outbox.send(
      `/v1/marks/${encodeURIComponent(id)}/resolve`,
      "POST",
      undefined,
      undefined,
      true,
    );
    return response !== null;
  }

  reviewStatus(seq: number) {
    return this.#reviews.reviewStatus(seq);
  }

  submitFeedback(request: SubmitFeedbackRequest = {}, revision?: string) {
    return this.#reviews.submitFeedback(request, revision);
  }

  async deleteCard(id: string): Promise<boolean> {
    const response = await this.#outbox.send(
      cardApiPath(id),
      "DELETE",
      undefined,
      undefined,
      true,
    );
    return response !== null;
  }

  setPalette(palette: Palette): Promise<unknown> {
    return this.#outbox.send("/v1/board/palette", "PUT", { palette }, undefined, true);
  }

  cardPermalink(card: Pick<Card, "id" | "url">): string {
    return cardPermalink(this.base, this.board, card);
  }

  async cardMarkdown(card: Pick<Card, "id" | "url">): Promise<string> {
    const response = await fetch(cardMarkdownUrl(card));
    if (!response.ok) throw new Error(`markdown export → ${response.status}`);
    return response.text();
  }

  async revertCard(cardId: string, targetSha: string): Promise<boolean> {
    const response = await this.#outbox.send("/v1/cards/revert", "POST", {
      cardId,
      targetSha,
      idempotencyKey: createIdempotencyKey(),
    });
    return response !== null;
  }

  async cardHistory(card: Card): Promise<Revision[]> {
    const raw = await this.#outbox.send(`${cardApiPath(card.id)}/history`, "GET");
    return revisionHistory(raw, card.rev);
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
      isDenied: () => this.#denied,
      markOnline: () => {
        this.online = true;
      },
      afterOwedWrites: (run) => void this.#outbox.runAfterReplay(run),
    });
  }

  flushFrames(): void {
    this.#frames.flushFrames();
  }

  get cardWriteCount(): number {
    return this.#outbox.cardWriteCount;
  }

  cardWritesSettled(): Promise<void> {
    return this.#outbox.cardWritesSettled();
  }

  #mayRequest(method: string): boolean {
    return this.online && (!this.readonly || method === "GET");
  }

  #json(path: string, init?: RequestInit, onResponse?: (response: Response) => void): Promise<unknown> {
    return requestJson(`${this.base}${boardPath(path, this.board)}`, path, init, onResponse);
  }
}
