import { Option, Schema } from "effect";
import { type MarkRecord, type MarkTarget, PickedView } from "../../domain/mark-record.ts";
import { isRepin } from "../../domain/mark-targets.ts";

type MarkState = Pick<MarkRecord, "cardRev" | "view">;

const decodeView = Schema.decodeUnknownOption(PickedView);

const shownState = (
  card: { readonly id: string; readonly rev: number },
  picked: unknown,
  shown: unknown,
): MarkState | string => {
  const seen = picked ?? shown;
  if (seen === undefined) return { cardRev: card.rev };
  const view = Option.getOrNull(decodeView(seen));
  if (view === null) return "invalid mark view";
  const { component, rev } = view;
  // why: the Worker has no component instances, so no Card there ever showed a component's values.
  if (component !== undefined) return `Card ${card.id} never showed these values of ${component.id} v${component.rev}.`;
  return picked === undefined ? { cardRev: rev, view } : { cardRev: rev };
};

export const workerMarkState = (
  cards: ReadonlyArray<{ readonly id: string; readonly rev: number }>,
  { cardId, element }: MarkTarget,
  shown?: unknown,
): MarkState | string => {
  const card = cards.find(({ id }) => id === cardId);
  return card === undefined ? {} : shownState(card, element?.view, shown);
};

export const isWorkerRepin = (from: MarkTarget, to: MarkTarget): boolean => isRepin(from, to);
