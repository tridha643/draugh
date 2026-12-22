import { cardPropsIn, instanceContent, parseInstance, updateProps, type CardProps, type PropValues } from "../../../../src/domain/card-props";
import type { Card } from "../../types";
import { isObj } from "../loose";
import { cardApiPath } from "./cardUrls";
import { createIdempotencyKey } from "./deskRequest";
import type { WriteOutbox } from "./writeOutbox";

export class CardPropsWriter {
  readonly #outbox: WriteOutbox;

  constructor(outbox: WriteOutbox) {
    this.#outbox = outbox;
  }

  apply(card: Card, spec: CardProps, values: PropValues): Promise<boolean> {
    const { component } = spec;
    return this.#rewrite(card, (content) => {
      if (component === undefined) return updateProps(content, spec, values);
      const { id: source, overrides } = component;
      const next = instanceContent({ source, values });
      const isShown = JSON.stringify(parseInstance(content)) === JSON.stringify({ source, values: overrides });
      return isShown && parseInstance(next) ? next : null;
    });
  }

  async detach(card: Card, { id: source, rev }: NonNullable<CardProps["component"]>, values: PropValues): Promise<boolean> {
    // why: `source` comes from the Card's own frame, which must not choose which Card's HTML gets copied.
    if (source !== card.component) return false;
    const main = await this.#read(source);
    if (main?.rev !== rev) return false;
    const spec = cardPropsIn(main.content);
    const content = spec && updateProps(main.content, spec, values);
    return this.#rewrite(card, (current) => (parseInstance(current)?.source === source ? content : null), { kits: main.kits });
  }

  async #read(id: string) {
    const saved = await this.#outbox.send(cardApiPath(id) + "?raw=1", "GET");
    if (!isObj(saved) || saved.kind !== "html" || typeof saved.content !== "string") return null;
    const { content, rev, baseVersion, kits = [] } = saved;
    return { content, rev, baseVersion, kits };
  }

  async #rewrite(card: Card, rewrite: (content: string) => string | null, extra = {}): Promise<boolean> {
    const current = await this.#read(card.id);
    if (current?.rev !== card.rev || typeof current.baseVersion !== "string") return false;
    const content = rewrite(current.content);
    if (content === null) return false;
    const result = await this.#outbox.send(cardApiPath(card.id), "PUT", { kind: "html", content, ...extra }, {
      "If-Match": current.baseVersion, "Idempotency-Key": createIdempotencyKey(),
    });
    return result !== null;
  }
}
