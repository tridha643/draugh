import type { Card } from "../../types";
import { cardApiPath } from "./cardUrls";
import type { LayoutJournal } from "./layoutJournal";
import type { WriteOutbox } from "./writeOutbox";

interface FrameWrite {
  body: Record<string, unknown>;
  readonly sendCopy: () => void;
  copied: Promise<unknown> | null;
  copiedBody: Record<string, unknown> | null;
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

  sendLayout(card: Card, zIndex: number, geomChanged: boolean, layout: LayoutJournal, writable: boolean): Promise<unknown> {
    const { x, y, w, h, heightMode } = card.frame;
    const frame = geomChanged ? { x, y, w, h, ...(heightMode ? { heightMode } : {}) } : undefined;
    const sent = this.sendFrame(card.id, { ...frame, zIndex, layoutGuard: layout.guard }, true);
    if (writable) layout.frame(card.id, zIndex, frame, sent);
    return sent;
  }

  flushFrames(): void {
    for (const write of this.#waitingFrames) write.sendCopy();
  }

  sendFrame(cardId: string, body: Record<string, unknown>, keepalive: boolean): Promise<unknown> {
    const path = `${cardApiPath(cardId)}/frame`;
    const last = this.#frameWrites.get(cardId);
    if (last?.sending === null && Object.keys(last.body).every((field) => field in body)) {
      last.body = body;
      return last.done;
    }
    const send = (): Promise<unknown> => {
      this.#waitingFrames.delete(write);
      write.sending = this.#outbox.send(path, "PATCH", write.body, undefined, keepalive);
      return write.sending;
    };
    // why: the page may survive, and then the original still has to follow a failed older move.
    const sendCopy = (): void => {
      if (write.copiedBody === write.body) return;
      write.copiedBody = write.body;
      write.copied = Promise.all([write.copied, this.#outbox.sendOnce(path, "PATCH", write.body)]);
    };
    const write: FrameWrite = { body, sendCopy, copied: null, copiedBody: null, sending: null, done: Promise.resolve() };
    const waits = last && !(last.sending && this.#outbox.owesWriteTo(path));
    if (waits) this.#waitingFrames.add(write);
    write.done = waits ? last.done.then(() => write.copied).then(send) : send();
    this.#frameWrites.set(cardId, write);
    this.#outbox.trackCardWrite(write.done);
    void write.done.finally(() => {
      if (this.#frameWrites.get(cardId) === write) this.#frameWrites.delete(cardId);
    });
    return write.done;
  }
}
