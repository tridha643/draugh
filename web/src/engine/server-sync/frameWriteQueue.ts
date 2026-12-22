import { cardApiPath } from "./cardUrls";
import type { WriteOutbox } from "./writeOutbox";

interface FrameWrite {
  body: Record<string, unknown>;
  readonly start: () => Promise<unknown>;
  sending: Promise<unknown> | null;
  done: Promise<unknown>;
}

export class FrameWriteQueue {
  readonly #outbox: WriteOutbox;
  readonly #frameWrites = new Map<string, FrameWrite>();
  readonly #waitingFrames = new Set<FrameWrite>();

  constructor(outbox: WriteOutbox) {
    this.#outbox = outbox;
  }

  flushFrames(): void {
    for (const write of this.#waitingFrames) void write.start();
  }

  sendFrame(cardId: string, body: Record<string, unknown>, keepalive: boolean): Promise<unknown> {
    const path = `${cardApiPath(cardId)}/frame`;
    const last = this.#frameWrites.get(cardId);
    if (last?.sending === null && Object.keys(last.body).every((field) => field in body)) {
      last.body = body;
      return last.done;
    }
    const start = (): Promise<unknown> => {
      this.#waitingFrames.delete(write);
      write.sending ??= this.#outbox.send(path, "PATCH", write.body, undefined, keepalive);
      return write.sending;
    };
    const write: FrameWrite = { body, start, sending: null, done: Promise.resolve() };
    const waits = last && !(last.sending && this.#outbox.owesWriteTo(path));
    if (waits) this.#waitingFrames.add(write);
    write.done = waits ? last.done.then(start) : start();
    this.#frameWrites.set(cardId, write);
    this.#outbox.trackCardWrite(write.done);
    void write.done.finally(() => {
      if (this.#frameWrites.get(cardId) === write) this.#frameWrites.delete(cardId);
    });
    return write.done;
  }
}
