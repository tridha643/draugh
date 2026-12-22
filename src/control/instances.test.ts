import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  humanCaller,
  makeCard,
  makeFakeBoardStore,
  makeFakeCapture,
  makeFakeEventBus,
  mid,
} from "../../test/fakes.ts";
import type { CardRecord } from "../domain/board.ts";
import { cardPropsIn, instanceContent } from "../domain/card-props.ts";
import { BoardStore } from "../ports/board-store.ts";
import { CaptureService } from "../ports/capture.ts";
import { deleteCard, forkCard, writeCard } from "./cards.ts";
import { getCardPng } from "./card-reads.ts";
import { createMark } from "./create-mark.ts";
import { createInstances } from "./instances.ts";
import { getMarkCropPng, updateMark } from "./marks.ts";

const controls = [
  { key: "tone", label: "Tone", type: "select", options: ["primary", "danger"], default: "primary" },
  { key: "radius", label: "Radius", type: "range", min: 0, max: 20, default: 8 },
];
const component = (values: Record<string, unknown> = {}, only = controls) =>
  `<script type="application/json" id="draugh-props">${JSON.stringify({ controls: only, values })}</script><button>Go</button>`;
const CARD_GUTTER = 120;
const frame = { x: 0, y: 0, w: 200, h: 100, zIndex: 1, heightMode: "fixed" } as const;
const button = makeCard("button", { kind: "html", title: "Button", content: component(), kits: ["issues"], frame });

const harness = (cards: ReadonlyArray<CardRecord> = [button]) => {
  const git = makeFakeBoardStore({ cards });
  const bus = makeFakeEventBus();
  const captured: Array<CardRecord | undefined> = [];
  const cropped: Array<ReadonlyArray<CardRecord>> = [];
  const { shape } = makeFakeCapture();
  const capture = Layer.succeed(CaptureService, {
    ...shape,
    renderCard: (card, palette) => {
      captured.push(card);
      return shape.renderCard(card, palette);
    },
    renderMarkCrop: (mark, board) => {
      cropped.push(board.cards);
      captured.push(board.cards.find((card) => card.id === mark.target.cardId));
      return shape.renderMarkCrop(mark, board);
    },
  });
  const layer = Layer.mergeAll(git.layer, bus.layer, capture);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  const card = async (id: string) =>
    (await run(Effect.flatMap(BoardStore, (store) => store.getCard(cid(id))))) ?? undefined;
  return { git, run, fail, card, bus, captured, cropped };
};

const request = (instances: Parameters<typeof createInstances>[0]["instances"], more = {}) => ({
  sourceId: cid("button"),
  instances,
  idempotencyKey: "matrix",
  ...more,
});
const spots = ({ cards }: { cards: ReadonlyArray<{ frame: { x: number; y: number } }> }) =>
  cards.map(({ frame: { x, y } }) => [x, y]);

describe("control/instances createInstances", () => {
  it("stores only each instance's own values and titles it by them", async () => {
    const { run, card, bus } = harness();
    const { cards } = await run(
      createInstances(
        request([{ values: { tone: "danger", radius: 4 } }, {}, { title: "Quiet", values: { radius: 0 } }]),
        agentCaller,
      ),
    );
    expect(cards.map(({ title }) => title)).toEqual(["danger · Radius 4 · Button", "Button", "Quiet"]);
    const first = await card(cards[0]!.id);
    expect(first).toMatchObject({ kind: "html", component: "button", frame: { w: 200, h: 100, heightMode: "fixed" } });
    expect(first?.content).toBe(instanceContent({ source: "button", values: { tone: "danger", radius: 4 } }));
    expect(bus.log.map(({ type, cardId }) => [type, cardId])).toEqual(cards.map(({ id }) => ["card.written", id]));
  });

  it("lays instances out in rows and defaults to a near-square grid", async () => {
    const at = { frame: { x: 1000, y: 50 } };
    const cells = (count: number) => Array.from({ length: count }, () => ({}));
    const grid = async (count: number, more = {}) =>
      spots(await harness().run(createInstances(request(cells(count), { ...at, ...more }), agentCaller)));
    expect(await grid(5)).toEqual([
      [1000, 50],
      [1264, 50],
      [1528, 50],
      [1000, 214],
      [1264, 214],
    ]);
    expect(await grid(3, { columns: 1 })).toEqual([
      [1000, 50],
      [1000, 214],
      [1000, 378],
    ]);
    expect(await grid(2, { frame: { x: 0, y: 500, w: 300, h: 40 } })).toEqual([
      [0, 500],
      [364, 500],
    ]);
  });

  it("fixes the height when the caller gives one", async () => {
    const auto = makeCard("button", { ...button, frame: { x: 0, y: 0, w: 200, h: 100, zIndex: 1 } });
    const { run, card } = harness([auto]);
    const { cards } = await run(createInstances(request([{}], { frame: { x: 0, y: 500, h: 40 } }), agentCaller));
    expect((await card(cards[0]!.id))?.frame).toMatchObject({ w: 200, h: 40, heightMode: "fixed" });
    const plain = await run(createInstances(request([{}], { idempotencyKey: "plain" }), agentCaller));
    expect((await card(plain.cards[0]!.id))?.frame.heightMode).not.toBe("fixed");
  });

  it("places the whole grid clear of the cards already there", async () => {
    const { run } = harness([button, makeCard("other", { frame: { x: 700, y: 0, w: 100, h: 100, zIndex: 1 } })]);
    const { cards } = await run(createInstances(request([{}, {}, {}, {}]), agentCaller));
    const overlaps = cards.filter(({ frame: f }) => f.x < 800 && f.x + 200 > 700 && f.y < 100 && f.y + 100 > 0);
    expect(overlaps).toEqual([]);
    expect(new Set(spots({ cards }).map(String)).size).toBe(4);
  });

  it("replays a retry without adding cards or moving the grid", async () => {
    const { run } = harness();
    const once = await run(createInstances(request([{}, { values: { radius: 4 } }]), agentCaller));
    const again = await run(createInstances(request([{}, { values: { radius: 4 } }]), agentCaller));
    expect(again.cards.map(({ id }) => id)).toEqual(once.cards.map(({ id }) => id));
    expect(spots(again)).toEqual(spots(once));
  });

  it("clears the whole grid, not only its first cell, and moves no further than it must", async () => {
    const originBeside = async (other: { readonly x: number; readonly y: number }) => {
      const obstacle = makeCard("other", { frame: { ...other, w: 10, h: 10, zIndex: 1 } });
      const { cards } = await harness([button, obstacle]).run(
        createInstances(request([{}, {}, {}, {}], { columns: 2 }), agentCaller),
      );
      return spots({ cards })[0];
    };
    const [x, gridW, gridH] = [200 + CARD_GUTTER, 464, 264];
    expect(await originBeside({ x, y: gridH + CARD_GUTTER })).toEqual([x, 0]);
    expect(await originBeside({ x, y: gridH + CARD_GUTTER - 1 })).not.toEqual([x, 0]);
    expect(await originBeside({ x: x + gridW + CARD_GUTTER, y: 0 })).toEqual([x, 0]);
    expect(await originBeside({ x: x + gridW + CARD_GUTTER - 1, y: 0 })).not.toEqual([x, 0]);
  });

  it("names the source in card history", async () => {
    const { run } = harness();
    const { cards } = await run(createInstances(request([{}]), agentCaller));
    const revisions = await run(Effect.flatMap(BoardStore, (store) => store.history(cards[0]!.id, 5)));
    expect(revisions).toMatchObject([{ message: "instance of button" }]);
  });

  it("explains a source it cannot use", async () => {
    const plain = makeCard("plain", { kind: "html", content: "<p>hi</p>" });
    const text = makeCard("text", { kind: "md", content: component() });
    const { run, fail } = harness([button, plain, text]);
    const from = (id: string) =>
      createInstances({ ...request([{}], { idempotencyKey: id }), sourceId: cid(id) }, agentCaller);
    expect(await fail(from("ghost"))).toMatchObject({ _tag: "NotFoundError", message: "card ghost not found" });
    for (const id of ["plain", "text"]) {
      expect((await fail(from(id))).message).toContain(`Card ${id} is not a component.`);
    }
    const { cards } = await run(from("button"));
    expect(await fail(from(cards[0]!.id))).toMatchObject({
      message: expect.stringContaining("is an instance. Use its main component button as sourceId."),
      issues: [{ path: "sourceId" }],
    });
  });

  it("writes nothing when a card would land past the largest number", async () => {
    const { fail, bus } = harness();
    const at = (frame: object) => fail(createInstances(request([{}, {}], { frame }), agentCaller));
    const message = "The grid reaches past the largest position a card can have.";
    const refused = { _tag: "BadRequestError", message, issues: [{ path: "frame", message }] };
    expect(await at({ x: 1e308, y: 0, w: 1e308 })).toMatchObject(refused);
    expect(bus.log).toEqual([]);
  });

  it("writes nothing when any value does not fit, and names each one", async () => {
    const { fail, bus } = harness();
    const bad = request([{ values: { radius: 4 } }, { values: { radius: 99, colour: "red" } }]);
    const error = await fail(createInstances(bad, agentCaller));
    expect(error).toMatchObject({
      _tag: "BadRequestError",
      message: "Some values do not fit the component's controls.",
      issues: [
        { path: "instances[1].values.radius", message: expect.stringMatching(/^99 does not fit .*"max":20/) },
        { path: "instances[1].values.colour", message: '"red" does not fit "any control"' },
      ],
    });
    expect(bus.log).toEqual([]);
  });

  it("needs the write scope", async () => {
    const reader = { ...agentCaller, scopes: new Set(["read"] as const) };
    expect((await harness().fail(createInstances(request([{}]), reader)))._tag).toBe("ForbiddenError");
  });
});

describe("control/instances after creation", () => {
  const seeded = async () => {
    const kit = harness();
    const { cards } = await kit.run(createInstances(request([{ values: { tone: "danger" } }]), agentCaller));
    const id = cards[0]!.id;
    const revise = async (content: string) => {
      const { baseVersion } = (await kit.card("button"))!;
      const write = { kind: "html", content, baseVersion, idempotencyKey: `edit-${baseVersion}` } as const;
      return kit.run(writeCard(cid("button"), write, agentCaller));
    };
    const target = { cardId: id, x: 0, y: 0, w: 200, h: 100 };
    const mark = (more = {}) =>
      kit.run(createMark({ text: "too loud", target, anchor: { x: 1, y: 1 }, ...more }, humanCaller));
    return { ...kit, id, revise, mark, target };
  };

  it("renders PNGs and crops from the current source with the instance's values and the source's kits", async () => {
    const { run, id, revise, mark, captured } = await seeded();
    await revise(component({ radius: 12 }));
    await run(getCardPng(id));
    const { id: markId } = await mark();
    await run(getMarkCropPng(markId));
    expect(captured).toHaveLength(2);
    for (const card of captured) {
      expect(card).toMatchObject({ id, kits: ["issues"] });
      expect(cardPropsIn(card!.content)?.values).toEqual({ tone: "danger", radius: 12 });
    }
  });

  it("resolves only the marked instance in a crop", async () => {
    const { run, card, mark, cropped } = await seeded();
    const { cards } = await run(createInstances(request([{}], { idempotencyKey: "other" }), agentCaller));
    await run(getMarkCropPng((await mark()).id));
    const other = await card(cards[0]!.id);
    expect(cropped[0]?.find(({ id }) => id === other?.id)).toEqual(other);
  });

  it("captures an ordinary card and an instance without its source", async () => {
    const { run, id, captured } = await seeded();
    await run(getCardPng(cid("button")));
    expect(captured[0]?.content).toBe(component());
    await run(deleteCard(cid("button"), humanCaller));
    await run(getCardPng(id));
    expect(captured[1]).toMatchObject({ kits: [], content: expect.stringContaining("not on the board") });
  });

  it("captures a Markdown card that quotes an instance as it is", async () => {
    const quoted = makeCard("quoted", { kind: "md", content: instanceContent({ source: "button", values: {} }) });
    const { run, captured } = harness([button, quoted]);
    await run(getCardPng(cid("quoted")));
    expect(captured).toEqual([quoted]);
  });

  it("does not index a Markdown card that quotes an instance", async () => {
    const { run, card } = harness();
    const content = instanceContent({ source: "button", values: {} });
    await run(writeCard(cid("quoted"), { kind: "md", content, baseVersion: null, idempotencyKey: "q" }, agentCaller));
    expect(await card("quoted")).not.toHaveProperty("component");
  });

  it("ignores a declaration that claims to be an instance", async () => {
    const component = { id: "button", title: "Button", rev: 1, values: {}, overrides: {} };
    const content = `<script type="application/json" id="draugh-props">${JSON.stringify({ controls, component })}</script>`;
    const claims = makeCard("claims", { kind: "html", content });
    const target = { cardId: cid("claims"), x: 0, y: 0, w: 1, h: 1 };
    const mark = createMark({ text: "hm", target, anchor: { x: 1, y: 1 } }, humanCaller);
    expect(await harness([button, claims]).run(mark)).not.toHaveProperty("view");
  });

  it("records the component and the values showing on a human mark", async () => {
    const { mark, revise } = await seeded();
    const saved = { rev: 1, props: { tone: "danger", radius: 8 }, component: { id: "button", rev: 1 } };
    expect(await mark()).toMatchObject({ cardRev: 1, view: saved });
    await revise(component({ radius: 12 }));
    expect((await mark()).view).toMatchObject({ props: { radius: 12 }, component: { rev: 2 } });
    const draft = { rev: 1, props: { tone: "danger", radius: 3 } };
    expect((await mark({ view: draft })).view).toEqual(draft);
  });

  it("keeps the revision and values the person saw when the source changes before the mark is saved", async () => {
    const { mark, revise, target, run } = await seeded();
    const seen = { rev: 1, props: { tone: "danger", radius: 8 }, component: { id: "button", rev: 1 } };
    const renamed = [controls[0]!, { ...controls[1]!, key: "corner" }];
    await revise(component({}, renamed));
    expect((await mark({ view: seen })).view).toEqual(seen);
    const element = { selector: "button", tag: "button", textSnippet: "", outerHtmlSnippet: "", view: seen };
    expect((await mark({ target: { ...target, element } })).target.element?.view).toEqual(seen);
    const latest = { ...seen, props: { tone: "danger", corner: 8 }, component: { id: "button", rev: 2 } };
    expect((await mark({ view: latest })).view).toEqual(latest);
    await run(deleteCard(cid("button"), humanCaller));
    expect((await mark({ view: seen })).view).toEqual(seen);
  });

  it("refuses a view that its component never showed", async () => {
    const { mark, revise, target, fail } = await seeded();
    await revise(component({}, [controls[0]!]));
    const at = (rev: number, props: Record<string, string | number>, more = {}) => ({
      rev: 1,
      props,
      component: { id: "button", rev },
      ...more,
    });
    const refuse = async (view: unknown) => {
      const element = { selector: "button", tag: "button", textSnippet: "", outerHtmlSnippet: "", view };
      const post = (more: object) =>
        fail(createMark({ text: "no", target, anchor: { x: 1, y: 1 }, ...more } as never, humanCaller));
      expect(await post({ view })).toMatchObject({ _tag: "BadRequestError", issues: [{ path: "view" }] });
      expect(await post({ target: { ...target, element } })).toMatchObject({ _tag: "BadRequestError" });
    };
    await refuse(at(2, { radius: 8 }));
    await refuse(at(1, { radius: 99 }));
    await refuse(at(3, { tone: "danger" }));
    await refuse(at(2, { tone: "danger" }, { component: { id: "button-x", rev: 2 } }));
    await refuse(at(2, { tone: "danger" }, { rev: 2, component: { id: "button-x", rev: 2 } }));
    expect((await mark({ view: at(2, { tone: "danger" }) })).view).toMatchObject({ component: { rev: 2 } });
  });

  it("accepts a view of a source revision that history does not list", async () => {
    const { git, run, revise, target } = await seeded();
    await revise(component({ radius: 2 }));
    for (const rev of [1, 2]) {
      const view = { rev: 1, props: { tone: "danger", radius: 8 }, component: { id: cid("button"), rev } };
      const note = createMark({ text: "hm", target, anchor: { x: 1, y: 1 }, view }, humanCaller);
      for (const history of [[], null]) {
        const store = { ...git.shape, history: () => Effect.succeed(history) };
        expect((await run(Effect.provideService(note, BoardStore, store))).view).toEqual(view);
      }
    }
  });

  it("checks a view against every version that had its revision, and refuses one no version could show", async () => {
    const { git, run, fail, revise, target } = await seeded();
    await revise("<p>plain</p>");
    const id = cid("button");
    const revisions = (await run(git.shape.history(id, 9)))!;
    const post = (rev: number, more: Partial<typeof git.shape>) => {
      const view = { rev: 1, props: { tone: "danger", radius: 8 }, component: { id, rev } };
      const note = createMark({ text: "hm", target, anchor: { x: 1, y: 1 }, view }, humanCaller);
      return Effect.provideService(note, BoardStore, { ...git.shape, ...more });
    };
    const recreated = revisions.map((revision) => ({ ...revision, rev: 1 }));
    expect(await run(post(1, { history: () => Effect.succeed(recreated) }))).toMatchObject({ cardRev: 1 });
    for (const [rev, more] of [
      [2, {}],
      [2, { history: () => Effect.succeed([]) }],
      [1, { contentAt: () => Effect.succeed(null) }],
    ] as const)
      expect(await fail(post(rev, more))).toMatchObject({
        _tag: "BadRequestError",
        message: expect.stringMatching(/^Card button-\w+ never showed these values of button v\d\.$/),
      });
  });

  it("keeps a view of an instance that has since been rewritten", async () => {
    const { run, id, card, mark } = await seeded();
    const { baseVersion } = (await card(id))!;
    const write = { kind: "html", content: "<p>own</p>", baseVersion, idempotencyKey: "own" } as const;
    await run(writeCard(id, write, humanCaller));
    const seen = { rev: 1, props: { tone: "danger", radius: 8 }, component: { id: "button", rev: 1 } };
    expect(await mark({ view: seen })).toMatchObject({ cardRev: 1, view: seen });
  });

  it("restamps the view when a mark moves to or from an instance", async () => {
    const { run, mark, target } = await seeded();
    const { id } = await mark();
    const moved = await run(updateMark(mid(id), { target: { ...target, cardId: cid("button") } }, humanCaller));
    expect(moved).not.toHaveProperty("view");
    expect(await run(updateMark(mid(id), { target }, humanCaller))).toMatchObject({ view: { component: { rev: 1 } } });
  });

  it("omits the view when the source has no controls or is gone", async () => {
    const { git, run, revise, mark } = await seeded();
    await revise("<p>plain</p>");
    const { id } = await mark();
    expect(await run(git.shape.getMark(mid(id)))).not.toHaveProperty("view");
    await run(deleteCard(cid("button"), humanCaller));
    expect(await mark()).not.toHaveProperty("view");
  });

  it("keeps the unsaved values shown on a card that is not an instance", async () => {
    const { mark, target } = await seeded();
    const view = { rev: 1, props: { radius: 3 } };
    expect((await mark({ view, target: { ...target, cardId: cid("button") } })).view).toEqual(view);
  });

  it("forks an instance into another instance, and a rewrite detaches it", async () => {
    const { run, card, id } = await seeded();
    const fork = await run(forkCard({ sourceId: id, id: cid("copy"), idempotencyKey: "f" }, agentCaller));
    expect(await card(fork.id)).toMatchObject({ component: "button" });
    const { baseVersion } = (await card("copy"))!;
    const write = { kind: "html", content: component(), baseVersion, idempotencyKey: "d" } as const;
    await run(writeCard(cid("copy"), write, agentCaller));
    expect(await card("copy")).not.toHaveProperty("component");
  });
});
