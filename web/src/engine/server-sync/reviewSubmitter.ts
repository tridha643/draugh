import { isObj } from "../loose";
import { createIdempotencyKey } from "./deskRequest";
import type { WriteOutbox } from "./writeOutbox";
import { readNumber, toArray } from "./wireFields";

interface ReviewReceipt {
  readonly seq: number;
  readonly submittedAt: string;
  readonly markIds: readonly string[];
  readonly count: number;
}

export class ReviewSubmitter {
  readonly #outbox: WriteOutbox;
  #pendingReview?: { fingerprint: string; key: string };

  constructor(outbox: WriteOutbox) {
    this.#outbox = outbox;
  }

  async reviewStatus(seq: number) {
    const result = await this.#outbox.send(`/v1/feedback/status?seq=${seq}`, "GET");
    const status = isObj(result) ? result.status : null;
    return status === "read" || status === "accepted" || status === "saved" || status === "checking" || status === "blocked" ? status : null;
  }

  async submitFeedback(request: object, revision?: string): Promise<ReviewReceipt | null> {
    const fingerprint = JSON.stringify([request, revision]);
    if (this.#pendingReview?.fingerprint !== fingerprint) {
      this.#pendingReview = { fingerprint, key: createIdempotencyKey() };
    }
    const pending = this.#pendingReview;
    const output = await this.#outbox.send("/v1/feedback/submit", "POST", request, { "Idempotency-Key": pending.key });
    if (!isObj(output) || typeof output.submittedAt !== "string") return null;
    if (this.#pendingReview === pending) this.#pendingReview = undefined;
    const markIds = toArray(output.markIds).filter((id): id is string => typeof id === "string");
    return {
      seq: readNumber(output.seq, 0),
      submittedAt: output.submittedAt,
      markIds,
      count: markIds.length,
    };
  }
}
