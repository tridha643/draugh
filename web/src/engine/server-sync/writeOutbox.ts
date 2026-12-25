import { UnreachableError } from "./deskRequest";

const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(["PUT", "PATCH", "DELETE"]);
const REPLAY_RETRY_MS = 2000;
const OUTBOX_MAX = 200;

interface OwedWrite {
  readonly path: string;
  readonly method: string;
  readonly body: string | undefined;
  readonly settle: (output: unknown) => void;
}

interface ReplayableRequest {
  readonly method: string;
  readonly body: string | undefined;
  readonly keepalive?: boolean;
}

export class WriteOutbox {
  readonly #request: (path: string, init: RequestInit) => Promise<unknown>;
  readonly #mayRequest: (method: string) => boolean;
  readonly #reportPending: (count: number) => void;
  readonly #owed: OwedWrite[] = [];
  #replaying: Promise<void> | null = null;
  #replayTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #sent = new Map<string, number>();
  #writeSeq = 0;
  readonly #writes = new Set<Promise<unknown>>();
  readonly #cardWrites = new Set<Promise<unknown>>();
  #cardWritesSent = 0;

  constructor(
    request: (path: string, init: RequestInit) => Promise<unknown>,
    mayRequest: (method: string) => boolean,
    reportPending: (count: number) => void,
  ) {
    this.#request = request;
    this.#mayRequest = mayRequest;
    this.#reportPending = reportPending;
  }

  owesWriteTo(path: string): boolean {
    return this.#owed.some((owed) => owed.path === path);
  }

  get cardWriteCount(): number {
    return this.#cardWritesSent;
  }

  unsettledWrites(): Promise<unknown>[] {
    return [...this.#writes];
  }

  async cardWritesSettled(): Promise<void> {
    while (this.#cardWrites.size > 0) await Promise.all(this.#cardWrites);
  }

  trackCardWrite(pending: Promise<unknown>): void {
    this.#track(this.#writes, pending);
    this.#track(this.#cardWrites, pending);
  }

  send(
    path: string,
    method: string,
    body?: unknown,
    headers?: Record<string, string>,
    keepalive = false,
  ): Promise<unknown> {
    return this.sendRaw(path, method, JSON.stringify(body), keepalive, headers);
  }

  sendRaw(path: string, method: string, body: string | undefined, keepalive: boolean, headers?: Record<string, string>): Promise<unknown> {
    const pending = this.#performRequest(path, method, body, keepalive, headers);
    if (method !== "GET") {
      this.#track(this.#writes, pending);
      if (path.startsWith("/v1/cards/")) {
        this.#cardWritesSent += 1;
        this.trackCardWrite(pending);
      }
    }
    return pending;
  }

  sendOnce(path: string, method: string, body: unknown): Promise<unknown> {
    return this.send(path, method, body, {}, true);
  }

  replay(): Promise<void> {
    if (this.#owed.length === 0) return Promise.resolve();
    this.#replaying ??= this.#replayOwed();
    return this.#replaying;
  }

  async runAfterReplay(run: () => void): Promise<void> {
    // why: a replay that began before the reconnect can fail on the old connection, so one more try follows it.
    if (this.#replaying) await this.#replaying;
    if (this.#owed.length > 0) await this.replay();
    run();
  }

  async #replayOwed(): Promise<void> {
    if (this.#replayTimer !== null) clearTimeout(this.#replayTimer);
    this.#replayTimer = null;
    try {
      for (let next = this.#owed[0]; next !== undefined; next = this.#owed[0]) {
        let output: unknown = null;
        try {
          output = await (this.#mayRequest(next.method)
            ? this.#request(next.path, { method: next.method, body: next.body })
            : null);
        } catch (error) {
          if (error instanceof UnreachableError) return;
        }
        this.#owed.shift();
        this.#reportPending(this.#owed.length);
        next.settle(output);
      }
    } finally {
      this.#replaying = null;
      if (this.#owed.length > 0) this.#scheduleReplay();
    }
  }

  #track(writes: Set<Promise<unknown>>, pending: Promise<unknown>): void {
    writes.add(pending);
    void pending.finally(() => writes.delete(pending));
  }

  async #performRequest(
    path: string,
    method: string,
    body: string | undefined,
    keepalive: boolean,
    headers?: Record<string, string>,
  ): Promise<unknown> {
    if (!this.#mayRequest(method)) return null;
    const request = { method, body, headers, ...(keepalive ? { keepalive } : {}) };
    const replayable = headers === undefined && IDEMPOTENT_METHODS.has(method);
    return replayable ? this.#sendOrQueue(path, request) : this.#request(path, request).catch(() => null);
  }

  async #sendOrQueue(path: string, request: ReplayableRequest): Promise<unknown> {
    const resourceKey = `${request.method} ${path}`;
    const seq = ++this.#writeSeq;
    this.#sent.set(resourceKey, seq);
    if (this.#owed.length > 0) return this.#enqueue(path, request);
    try {
      return await this.#request(path, request);
    } catch (error) {
      const isLatestOutage = error instanceof UnreachableError && this.#sent.get(resourceKey) === seq;
      return isLatestOutage ? this.#enqueue(path, request) : null;
    }
  }

  #enqueue(path: string, { method, body }: ReplayableRequest): Promise<unknown> {
    if (this.#owed.length >= OUTBOX_MAX) return Promise.resolve(null);
    return new Promise((settle) => {
      this.#owed.push({ path, method, body, settle });
      this.#reportPending(this.#owed.length);
      this.#scheduleReplay();
    });
  }

  #scheduleReplay(): void {
    if (this.#replaying || this.#replayTimer !== null) return;
    this.#replayTimer = setTimeout(() => {
      this.#replayTimer = null;
      void this.replay();
    }, REPLAY_RETRY_MS);
  }
}
