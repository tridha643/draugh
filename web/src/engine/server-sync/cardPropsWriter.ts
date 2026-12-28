import { cardPropsIn, instanceContent, parseCardProps, parseInstance, updateProps, type CardProps, type PropValues } from "../../../../src/domain/card-props";
import type { Card } from "../../types";
import { isObj } from "../loose";
import { cardApiPath } from "./cardUrls";
import { createIdempotencyKey } from "./deskRequest";
import type { WriteOutbox } from "./writeOutbox";

export interface PropsDraft {
  readonly rev: number;
  readonly declaration: string;
  readonly values: PropValues;
}

function withValues(content: string, spec: CardProps, values: PropValues): string | null {
  const { component } = spec;
  if (component === undefined) return updateProps(content, spec, values);
  const { id: source, overrides } = component;
  const next = instanceContent({ source, values });
  const isShown = JSON.stringify(parseInstance(content)) === JSON.stringify({ source, values: overrides });
  return isShown && parseInstance(next) ? next : null;
}

export class CardPropsWriter {
  readonly #outbox: WriteOutbox;

  constructor(outbox: WriteOutbox) {
    this.#outbox = outbox;
  }

  apply(card: Card, spec: CardProps, values: PropValues): Promise<boolean> {
    return this.#rewrite(card, (content) => withValues(content, spec, values));
  }

  async draftContent(cardId: string, { rev, declaration, values }: PropsDraft): Promise<string | null> {
    const spec = parseCardProps(declaration);
    const current = await this.#read(cardId);
    if (!spec || current?.rev !== rev) return null;
    const { component } = spec;
    // why: a value that matches the main component stays unset, so the copy still follows later changes to it.
    const own = component
      ? Object.fromEntries(Object.entries(values).filter(([key, value]) => value === component.overrides[key] || value !== component.values[key]))
      : values;
    return withValues(current.content, spec, own);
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
