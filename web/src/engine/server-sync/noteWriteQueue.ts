import type { Mark } from "../../types";
import type { Bounds } from "../../../../src/domain/geo";
import { noteSizeWire, noteWire } from "../noteWire";
import type { PropView } from "../propView";
import { toMark } from "./markDecode";
import type { WriteOutbox } from "./writeOutbox";

export class NoteWriteQueue {
  readonly #outbox: WriteOutbox;
  readonly #noteUpdates = new Map<string, Promise<unknown>>();

  constructor(outbox: WriteOutbox) {
    this.#outbox = outbox;
  }

  unsettledWrites(): Promise<unknown>[] {
    return [...this.#outbox.unsettledWrites(), ...this.#noteUpdates.values()];
  }

  async postNote(mark: Mark, frame: Bounds | null, keepalive: boolean, view?: PropView): Promise<Mark | null> {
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
      ...(view ? { view } : {}),
    };
    const response = await this.#outbox.send(
      "/v1/marks",
      "POST",
      body,
      { "Idempotency-Key": mark.id },
      keepalive,
    );
    return toMark(response);
  }

  async updateNote(mark: Mark, frame: Bounds | null, keepalive: boolean): Promise<boolean> {
    const note = mark.note;
    if (!note) return false;
    const body = {
      text: note.text,
      tone: note.tone ?? "default",
      noteSize: noteSizeWire(note),
      ...noteWire(mark, frame),
    };
    const update = () => this.#outbox.send(`/v1/marks/${encodeURIComponent(mark.id)}`, "PATCH", body, undefined, keepalive);
    const previous = this.#noteUpdates.get(mark.id);
    const pending = previous ? previous.then(update) : update();
    this.#noteUpdates.set(mark.id, pending);
    const response = await pending;
    if (this.#noteUpdates.get(mark.id) === pending) this.#noteUpdates.delete(mark.id);
    return response !== null;
  }
}
