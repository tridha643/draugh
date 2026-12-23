import { Effect } from "effect";
import type { CardRecord } from "../domain/board.ts";
import { cardPropsIn, misfitKeys, type PropValues } from "../domain/card-props.ts";
import type { MarkRecord } from "../domain/mark-record.ts";
import { BoardStore } from "../ports/board-store.ts";
import { BadRequestError } from "../ports/errors.ts";
import { instanceView } from "./instances.ts";

type ShownView = NonNullable<MarkRecord["view"]>;

const MAX_REVISIONS = 1_000;

const fits = (content: string | null, props: PropValues): boolean => {
  const spec = content === null ? null : cardPropsIn(content);
  return spec !== null && misfitKeys(spec.controls, props).length === 0;
};

const couldShow = Effect.fn(function* (main: CardRecord, rev: number, props: PropValues) {
  if (rev === main.rev && fits(main.content, props)) return true;
  const store = yield* BoardStore;
  const revisions = (yield* store.history(main.id, MAX_REVISIONS)) ?? [];
  const named = revisions.filter((revision) => revision.rev === rev);
  // why: older Boards and the bounded history window can leave past revisions unlisted.
  if (named.length === 0) return rev < main.rev;
  const contents = yield* Effect.forEach(named, ({ sha }) => store.contentAt(main.id, sha));
  return contents.some((content) => fits(content, props));
});

// why: the source can change before a mark is saved, so the view is checked against the revision it names.
const requireShownView = Effect.fn(function* (
  card: Pick<CardRecord, "id" | "rev" | "component">,
  { rev, props, component }: ShownView,
) {
  if (component === undefined) return;
  const isOtherSource = rev >= card.rev && component.id !== card.component;
  const main = yield* (yield* BoardStore).getCard(component.id);
  if (!isOtherSource && (main === null || (yield* couldShow(main, component.rev, props)))) return;
  const message = `Card ${card.id} never showed these values of ${component.id} v${component.rev}.`;
  return yield* new BadRequestError({ message, issues: [{ path: "view", message }] });
});

export const shownState = Effect.fn(function* (
  card: Pick<CardRecord, "id" | "rev" | "component">,
  picked: ShownView | undefined,
  shown: ShownView | undefined,
) {
  const seen = picked ?? shown;
  if (seen !== undefined) yield* requireShownView(card, seen);
  const none: Pick<MarkRecord, "cardRev" | "view"> = {};
  if (picked !== undefined) return { ...none, cardRev: picked.rev };
  const view = shown ?? (yield* instanceView(card));
  return view === undefined ? { ...none, cardRev: card.rev } : { ...none, cardRev: view.rev, view };
});
