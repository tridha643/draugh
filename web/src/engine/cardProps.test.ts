import { afterEach, describe, expect, it, vi } from "vitest";
import { parseBridgeMessage } from "./bridge";
import { parseCardProps, updateProps } from "./cardProps";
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
  });
});
