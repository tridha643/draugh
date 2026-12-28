import { afterEach, describe, expect, it, vi } from "vitest";
import { parseBridgeMessage } from "./bridge";
import { instanceContent, parseCardProps, updateProps, type PropValues } from "../../../src/domain/card-props";
import { noteView, propsDrafts } from "../primitives/liveCardFrames";
import { shownView } from "./propView";
import { DeskClient } from "./server-sync/deskClient";
import { toCard } from "./server-sync/cardDecode";
import { toMark } from "./server-sync/markDecode";

const gap = { key: "gap", type: "range", label: "Gap", min: -3, max: 8, step: 0.5, default: 2 };
const controls = [
  gap,
  { key: "side", type: "select", label: "Side", options: ["before", "after"], default: "after" },
  { key: "visible", type: "toggle", label: "Visible", default: true },
];
const declaration = JSON.stringify({ controls, values: { visible: false } });
const source = (json: string) => `<script type="application/json" id="draugh-props">${json}</script><p>unchanged</p>`;
const spec = parseCardProps(declaration)!;

describe("Card props", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resolves only validated controls, including false and negative values", () => {
    expect(parseBridgeMessage({ type: "desk:props-ready", declaration })).toEqual({
      kind: "props-ready",
      declaration,
      rev: undefined,
      spec: { controls, values: { gap: 2, side: "after", visible: false } },
    });
    for (const values of [
      { gap: -3.1 },
      { gap: 9 },
      { gap: 1.1 },
      { visible: 1 },
      { side: "other" },
      { text: "extra" },
    ]) {
      expect(parseCardProps(JSON.stringify({ controls, values }))).toBeNull();
    }
    for (const invalid of [
      [],
      [gap, gap],
      [{ ...gap, step: 0 }],
      [{ ...gap, key: "__proto__" }],
      [{ ...gap, type: "onclick" }],
    ]) {
      expect(parseCardProps(JSON.stringify({ controls: invalid }))).toBeNull();
    }
    expect(parseBridgeMessage({ type: "desk:props-ready", declaration: "{" })).toBeNull();
  });

  it("patches only the declared props and prevents injecting an end tag", () => {
    const applied = { ...spec.values, gap: -1.5 };
    expect(updateProps(source(declaration), spec, applied)).toBe(source(JSON.stringify({ controls, values: applied })));
    expect(updateProps(source(declaration).repeat(2), spec, applied)).toBeNull();
    expect(updateProps(source(declaration), spec, { ...applied, gap: 88 })).toBeNull();
    expect(updateProps(source(declaration.replace("gap", "stale")), spec, applied)).toBeNull();
    const raw = declaration.replace("Gap", "\\u003c/script>");
    expect(updateProps(source(raw), parseCardProps(raw)!, applied)).toContain("\\u003c/script>");
  });

  it("uses the current version from the same board and refuses a stale revision", async () => {
    const client = new DeskClient("", "demo");
    client.online = true;
    const card = toCard({ id: "test", kind: "html", rev: 2 })!;
    const current = { ...card, baseVersion: "abc", content: source(declaration) };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(current))
      .mockResolvedValueOnce(Response.json({ rev: 3 }))
      .mockResolvedValueOnce(Response.json({ ...current, rev: 3 }));
    vi.stubGlobal("fetch", fetcher);
    const draft = { ...spec.values, gap: 3 };
    expect(await client.applyCardProps(card, spec, draft)).toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      "/v1/cards/test?raw=1&board=demo",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "/v1/cards/test?board=demo",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "If-Match": "abc", "Idempotency-Key": expect.any(String) }),
        body: JSON.stringify({ kind: "html", content: source(JSON.stringify({ controls, values: draft })) }),
      }),
    );
    expect(await client.applyCardProps(card, spec, draft)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("keeps a picked preview when round-tripping a Mark", () => {
    const view = { rev: 2, props: spec.values };
    const read = (view: unknown) =>
      toMark({ id: "m1", target: { cardId: "test", element: { selector: "#target", view } } });
    expect(read(view)?.element?.view).toEqual(view);
    expect(read({ rev: -1, props: [] })?.element?.view).toBeUndefined();
    const linked = { ...view, component: { id: "main", rev: 3 } };
    expect(read(linked)?.element?.view).toEqual(linked);
    expect(read({ ...view, component: { id: "main", rev: 0 } })?.element?.view).toEqual(view);
  });

  const online = (...answers: unknown[]) => {
    const client = new DeskClient("", "demo");
    client.online = true;
    const fetcher = vi.fn();
    for (const answer of answers) fetcher.mockResolvedValueOnce(Response.json(answer));
    vi.stubGlobal("fetch", fetcher);
    const sent = (): unknown[] => fetcher.mock.calls.map(([url, init]) => [init.method, url, init.body && JSON.parse(init.body)]);
    return { client, sent };
  };
  const instance = toCard({ id: "copy", kind: "html", rev: 1, component: "main" })!;
  const link = { id: "main", title: "Main", rev: 2, values: spec.values, overrides: { gap: 3 } };
  const saved = { ...instance, baseVersion: "abc", content: instanceContent({ source: "main", values: { gap: 3 } }) };

  it("saves only an instance's own values", async () => {
    expect(instance.component).toBe("main");
    const { client, sent } = online(saved, { rev: 2 }, { ...saved, content: "<p>detached</p>" });
    const linked = { ...spec, component: link };
    expect(await client.applyCardProps(instance, linked, { side: "before" })).toBe(true);
    expect(sent()[1]).toEqual([
      "PUT",
      "/v1/cards/copy?board=demo",
      { kind: "html", content: instanceContent({ source: "main", values: { side: "before" } }) },
    ]);
    expect(await client.applyCardProps(instance, linked, {})).toBe(false);
    expect(sent()).toHaveLength(3);
  });

  it("forks a Card with the values being tried and leaves the original alone", async () => {
    const card = { id: "test", kind: "html", rev: 2, content: source(declaration) };
    const { client, sent } = online(card, { id: "fork", kind: "html", frame: { x: 500, y: 0, w: 380, h: 245 } });
    const values = { ...spec.values, gap: 3 };
    expect(await client.forkCard("test", { rev: 2, declaration, values })).toMatchObject({ id: "fork", frame: { x: 500, w: 380 } });
    expect(sent()).toEqual([
      ["GET", "/v1/cards/test?raw=1&board=demo", undefined],
      ["POST", "/v1/cards/test/fork?board=demo", { content: source(JSON.stringify({ controls, values })), idempotencyKey: expect.any(String) }],
    ]);
  });

  it("forks an instance with only its own values, so it still follows the main component", async () => {
    const { client, sent } = online(saved, { id: "fork" }, saved, { id: "fork" });
    const shown = JSON.stringify({ controls, values: { ...spec.values, gap: 3 }, component: link });
    await client.forkCard("copy", { rev: 1, declaration: shown, values: { ...spec.values, gap: 3, side: "before" } });
    await client.forkCard("copy", { rev: 1, declaration: shown, values: { ...spec.values, side: "before" } });
    const forkedWith = (values: PropValues) => expect.arrayContaining([expect.objectContaining({ content: instanceContent({ source: "main", values }) })]);
    expect(sent()[1]).toEqual(forkedWith({ gap: 3, side: "before" }));
    expect(sent()[3]).toEqual(forkedWith({ side: "before" }));
  });

  it("does not fork a preview of a revision that is no longer saved", async () => {
    const { client, sent } = online({ id: "test", kind: "html", rev: 3, content: source(declaration) });
    expect(await client.forkCard("test", { rev: 2, declaration, values: spec.values })).toBeNull();
    expect(sent()).toHaveLength(1);
  });

  it("does not replace saved values the panel never showed", async () => {
    const { client, sent } = online(saved, { rev: 2 });
    const older = { ...spec, component: { ...link, overrides: {} } };
    expect(await client.applyCardProps(instance, older, {})).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it("refuses to save more values than an instance can hold", async () => {
    const values = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, i]));
    const { client, sent } = online(saved, saved, { rev: 2 });
    const linked = { ...spec, component: link };
    expect(await client.applyCardProps(instance, linked, values(65))).toBe(false);
    expect(await client.applyCardProps(instance, linked, values(64))).toBe(true);
    expect(sent().map((call) => (call as string[])[0])).toEqual(["GET", "GET", "PUT"]);
  });

  it("detaches an instance into a copy of the main component with its current values", async () => {
    const main = { kind: "html", rev: 2, content: source(declaration), kits: ["issues"] };
    const { client, sent } = online(main, saved, { rev: 2 });
    const values = { ...spec.values, gap: 3 };
    expect(await client.detachInstance(instance, link, values)).toBe(true);
    expect(sent()).toEqual([
      ["GET", "/v1/cards/main?raw=1&board=demo", undefined],
      ["GET", "/v1/cards/copy?raw=1&board=demo", undefined],
      ["PUT", "/v1/cards/copy?board=demo", { kind: "html", content: source(JSON.stringify({ controls, values })), kits: ["issues"] }],
    ]);
  });

  it("does not detach when the main component has no controls or the Card is no longer an instance", async () => {
    const plain = online({ kind: "html", rev: 2, content: "<p>plain</p>" }, saved);
    expect(await plain.client.detachInstance(instance, link, {})).toBe(false);
    const rewritten = online({ kind: "html", rev: 2, content: source(declaration) }, { ...saved, content: "<p>own</p>" });
    expect(await rewritten.client.detachInstance(instance, link, spec.values)).toBe(false);
    expect([...plain.sent(), ...rewritten.sent()].map((call) => (call as string[])[0])).toEqual(["GET", "GET", "GET", "GET"]);
  });

  it("copies only the main component that both the Board and the saved Card name", async () => {
    const other = { kind: "html", rev: 2, content: source(declaration) };
    const forged = online(other, saved, { rev: 2 });
    expect(await forged.client.detachInstance(instance, { ...link, id: "other" }, spec.values)).toBe(false);
    expect(forged.sent()).toEqual([]);
    const moved = { ...saved, content: instanceContent({ source: "other", values: {} }) };
    const stale = online(other, moved, { rev: 2 });
    expect(await stale.client.detachInstance(instance, link, spec.values)).toBe(false);
    expect(stale.sent().map((call) => (call as string[])[0])).not.toContain("PUT");
  });

  it("does not detach into a main component newer than the one showing", async () => {
    const { client, sent } = online({ kind: "html", rev: 3, content: source(declaration) }, saved, { rev: 2 });
    expect(await client.detachInstance(instance, link, spec.values)).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it("sends the unsaved values showing when a note is pinned to the Card", async () => {
    propsDrafts.set("copy", { rev: 1, declaration, values: { gap: 5 }, component: { id: "main", rev: 2 } });
    const mark = toMark({ id: "local-1", text: "wider", target: { cardId: "copy" } })!;
    const view = noteView(mark);
    expect(view).toEqual({ rev: 1, props: { gap: 5 }, component: { id: "main", rev: 2 } });
    expect(noteView({ cardId: "other" })).toBeUndefined();
    expect(noteView({ cardId: null })).toBeUndefined();
    const element = toMark({ id: "m2", target: { cardId: "copy", element: { selector: "#b" } } })!;
    expect(noteView(element)).toBeUndefined();
    const { client, sent } = online({ id: "m1" }, { id: "m2" });
    await client.postNote({ ...mark, note: { text: "wider", dx: 0, dy: 0 } } as typeof mark, null, false, view);
    await client.postNote({ ...mark, id: "local-2", note: { text: "wider", dx: 0, dy: 0 } } as typeof mark, null);
    expect(sent()).toEqual([
      ["POST", "/v1/marks?board=demo", expect.objectContaining({ view })],
      ["POST", "/v1/marks?board=demo", expect.not.objectContaining({ view: expect.anything() })],
    ]);
    propsDrafts.clear();
  });

  it("records the draft showing on a picked instance only while it belongs to the shown revision", () => {
    const linked = { ...spec, component: link };
    const component = { id: "main", rev: 2 };
    const draft = { rev: 1, values: { gap: 5 } };
    expect(shownView(1, linked, draft)).toEqual({ rev: 1, props: { gap: 5 }, component });
    expect(shownView(2, linked, draft)).toEqual({ rev: 2, props: spec.values, component });
    expect(shownView(1, spec, undefined)).toEqual({ rev: 1, props: spec.values });
    expect(shownView(1, undefined, draft)).toEqual({ rev: 1, props: {} });
  });
});
