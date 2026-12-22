import { Effect, Schema } from "effect";
import type { Caller, CreateInstancesRequest, DeskEvent } from "../domain/api.ts";
import type { InstanceId } from "../domain/board-ids.ts";
import { Frame, type CardRecord } from "../domain/board.ts";
import { forkCardId } from "../domain/card-meta.ts";
import { renderInstance } from "../domain/card-instance.ts";
import { cardPropsIn, instanceContent, misfitKeys, parseInstance, type CardProps } from "../domain/card-props.ts";
import type { MarkRecord } from "../domain/mark-record.ts";
import { MAX_TITLE_CHARS } from "../domain/limits.ts";
import { truncateText } from "../domain/mark-views.ts";
import { autoCardOrigin, cardObstacles, type Scene } from "../domain/placement.ts";
import { cardWriteView } from "../domain/views.ts";
import { BoardStore } from "../ports/board-store.ts";
import { BadRequestError } from "../ports/errors.ts";
import { EventBus } from "../ports/events.ts";
import { drainUserFeedback, nowIso, requireScope } from "./feedback.ts";

type InstancesRequest = typeof CreateInstancesRequest.Type;

const GRID_GAP = 64;

const isFrame = Schema.is(Frame);

const notComponent = (main: CardRecord): BadRequestError => {
  const reason =
    main.component === undefined
      ? 'is not a component. Give it one valid <script type="application/json" id="draugh-props"> with controls.'
      : `is an instance. Use its main component ${main.component} as sourceId.`;
  return new BadRequestError({ message: `Card ${main.id} ${reason}`, issues: [{ path: "sourceId", message: reason }] });
};

const misfitIssues = ({ controls }: CardProps, { instances }: InstancesRequest) =>
  instances.flatMap(({ values = {} }, i) =>
    misfitKeys(controls, values).map((key) => ({
      path: `instances[${i}].values.${key}`,
      message: `${JSON.stringify(values[key])} does not fit ${JSON.stringify(controls.find((c) => c.key === key) ?? "any control")}`,
    })),
  );

const gridFrames = (board: Scene, main: Frame, req: InstancesRequest): ReadonlyArray<Frame> => {
  const count = req.instances.length;
  const columns = Math.min(count, req.columns ?? Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / columns);
  const cell: Frame = { ...main, ...(req.frame?.h === undefined ? {} : { heightMode: "fixed" }), ...req.frame };
  const [dx, dy] = [cell.w + GRID_GAP, cell.h + GRID_GAP];
  const { x, y } =
    req.frame ?? autoCardOrigin(cardObstacles(board), main, { w: columns * dx - GRID_GAP, h: rows * dy - GRID_GAP });
  return req.instances.map((_, i) => ({ ...cell, x: x + (i % columns) * dx, y: y + Math.floor(i / columns) * dy }));
};

const variantTitle = (main: CardRecord, { controls }: CardProps, values: CardProps["values"]): string =>
  [
    ...controls
      .filter((c) => Object.hasOwn(values, c.key))
      .map((c) => (c.type === "select" ? String(values[c.key]) : `${c.label} ${String(values[c.key])}`)),
    main.title,
  ].join(" · ");

const buildInstances = (req: InstancesRequest, author: InstanceId) => (main: CardRecord, latest: Scene) => {
  const { sourceId, idempotencyKey, instances } = req;
  const props = main.kind === "html" ? cardPropsIn(main.content) : null;
  if (props === null) return notComponent(main);
  const issues = misfitIssues(props, req);
  if (issues.length !== 0)
    return new BadRequestError({ message: "Some values do not fit the component's controls.", issues });
  const frames = gridFrames(latest, main.frame, req);
  if (!frames.every(isFrame)) {
    const message = "The grid reaches past the largest position a card can have.";
    return new BadRequestError({ message, issues: [{ path: "frame", message }] });
  }
  return instances.map(({ title, values = {} }, i) => ({
    // why: no instance name contains "/", so a cell never takes the ID of a fork that uses the same key.
    id: forkCardId(sourceId, `${author}/${i}`, idempotencyKey),
    kind: "html" as const,
    title: title ?? truncateText(variantTitle(main, props, values), MAX_TITLE_CHARS),
    content: instanceContent({ source: sourceId, values }),
    baseVersion: null,
    frame: frames[i],
    edges: undefined,
    message: `instance of ${sourceId}`,
  }));
};

export const createInstances = Effect.fn(function* (req: InstancesRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* BoardStore;
  const { instance, kind: authorKind } = caller;
  const at = yield* nowIso;
  const events: DeskEvent[] = [];
  const cards = yield* store.deriveCards(req, instance, buildInstances(req, instance), ({ id: cardId, seq }) => {
    const event: DeskEvent = { type: "card.written", instance, authorKind, at, seq, cardId, markId: null };
    events.push(event);
    return event;
  });
  const bus = yield* EventBus;
  yield* Effect.forEach(events, (event) => bus.publish(event, "committed"));
  return { cards: cards.map((card) => cardWriteView(card)), userFeedback: yield* drainUserFeedback(caller) };
});

export const renderedCard = Effect.fn(function* (card: CardRecord) {
  const ref = parseInstance(card.content);
  if (card.component === undefined || ref === null) return card;
  const main = yield* (yield* BoardStore).getCard(card.component);
  const rendered: CardRecord = { ...card, content: renderInstance(ref, main), kits: main?.kits ?? [] };
  return rendered;
});

export const instanceView = Effect.fn(function* ({ id, component }: Pick<CardRecord, "id" | "component">) {
  if (component === undefined) return undefined;
  const card = yield* (yield* BoardStore).getCard(id);
  const props = card && cardPropsIn((yield* renderedCard(card)).content);
  if (!card || !props?.component) return undefined;
  const { rev } = props.component;
  const view: NonNullable<MarkRecord["view"]> = {
    rev: card.rev,
    props: props.values,
    component: { id: component, rev },
  };
  return view;
});
