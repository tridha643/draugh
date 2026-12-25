import type { Frame } from "../../types";
import { isObj } from "../loose";
import { canvasChanges, type Canvas } from "./canvasChanges";
import { createIdempotencyKey, DeniedError } from "./deskRequest";

type Changes = ReturnType<typeof canvasChanges>;
type Geometry = { readonly zIndex: number; frame?: Frame };
export type LayoutNotice = { readonly key: string; readonly raw: string } | "unavailable" | null;

export class LayoutJournal {
  readonly #frames = new Map<string, Geometry>();
  readonly #id = createIdempotencyKey();
  #canvas: Changes = null;
  #prefix = "";
  #blocked = true;
  #seq = 0;
  #notice: LayoutNotice = null;
  #listener?: () => void;
  guard?: { instance: string };

  subscribe = (listener: () => void) => {
    this.#listener = listener;
    return () => { this.#listener = undefined; };
  };

  snapshot = () => this.#notice;

  open(base: string, board: string, instance: string | null, seq: number): void {
    if (this.guard && this.guard.instance !== instance) {
      this.#blocked = true;
      this.#show(null);
      throw new DeniedError("Layout owner changed");
    }
    if (!instance) return;
    if (!this.pending) this.#seq = Math.max(this.#seq, seq);
    if (!this.#blocked) return;
    this.#blocked = false;
    this.guard = { instance };
    this.#prefix = `draugh.layout.v1:${JSON.stringify([base, board, instance])}:`;
    this.findRecovery();
  }

  get pending(): boolean {
    return this.#canvas !== null || this.#frames.size > 0;
  }

  findRecovery(): void {
    if (this.#blocked) return;
    try {
      // why: tab-local storage survives a reload. Each mount owns its writes, including late acknowledgements.
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (!key?.startsWith(this.#prefix) || key === this.#prefix + this.#id) continue;
        const raw = sessionStorage.getItem(key);
        if (raw !== null) return this.#show({ key, raw });
      }
      this.#show(null);
    } catch {
      this.#show(this.pending ? "unavailable" : null);
    }
  }

  frame(id: string, zIndex: number, frame: Frame | undefined, sent: Promise<unknown>): void {
    if (!this.guard) return;
    const next = { frame: frame ?? this.#frames.get(id)?.frame, zIndex };
    this.#frames.set(id, next);
    this.#persist();
    void sent.then((reply) => {
      if (!this.acknowledge(reply)) return;
      const current = this.#frames.get(id);
      if (current && current.frame === frame) current.frame = undefined;
      if (current === next && !current.frame) this.#frames.delete(id);
      this.#persist();
    });
  }

  canvas(base: Canvas, latest: Canvas, resend: ReadonlySet<string>): void {
    if (!this.guard) return;
    this.#canvas = base === latest && !resend.size ? null : canvasChanges(base, latest, resend);
    this.#persist();
  }

  acknowledge(reply: unknown): boolean {
    if (!isObj(reply) || typeof reply.seq !== "number" || !Number.isSafeInteger(reply.seq) || reply.seq <= 0) return false;
    if (reply.seq === this.#seq + 1) this.#seq = reply.seq;
    return true;
  }

  #show(notice: LayoutNotice): void {
    this.#notice = notice;
    this.#listener?.();
  }

  #persist(): void {
    const key = this.#prefix + this.#id;
    try {
      if (this.pending) sessionStorage.setItem(key, JSON.stringify({ seq: this.#seq, cards: [...this.#frames], canvas: this.#canvas }));
      else sessionStorage.removeItem(key);
      if (this.#notice === "unavailable") this.findRecovery();
    } catch {
      if (!this.#notice || this.#notice === "unavailable") this.#show(this.pending ? "unavailable" : null);
    }
  }
}
