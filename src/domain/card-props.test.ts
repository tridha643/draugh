import { describe, expect, it } from "vitest";
import { instanceProps, renderInstance } from "./card-instance.ts";
import {
  cardPropsIn,
  defaultValues,
  fitsControl,
  instanceContent,
  isPropValues,
  MAX_CONTROLS,
  misfitKeys,
  parseCardProps,
  parseInstance,
  resolveValues,
  updateProps,
  type CardProps,
  type Control,
} from "./card-props.ts";

const range = { key: "radius", label: "Radius", type: "range", min: 0, max: 20, default: 8 } as const;
const tone = {
  key: "tone",
  label: "Tone",
  type: "select",
  options: ["primary", "danger"],
  default: "primary",
} as const;
const fill = { key: "fill", label: "Fill", type: "color", default: "#2f3cff" } as const;
const wide = { key: "wide", label: "Wide", type: "toggle", default: false } as const;
const controls: ReadonlyArray<Control> = [range, tone, fill, wide];
const declare = (json: unknown) =>
  `<script type="application/json" id="draugh-props">${JSON.stringify(json)}</script><button>Go</button>`;
const parse = (json: unknown): CardProps | null => parseCardProps(JSON.stringify(json));
const withControl = (control: unknown): CardProps | null => parse({ controls: [control] });

const main = {
  id: "button",
  kind: "html",
  title: "Button",
  rev: 3,
  content: declare({ controls, values: { radius: 4 } }),
};
const mainValues = { radius: 4, tone: "primary", fill: "#2f3cff", wide: false };

describe("domain/card-props controls", () => {
  it("accepts every control type and resolves saved values over defaults", () => {
    expect(parse({ controls })).toEqual({ controls, values: defaultValues(controls) });
    expect(parse({ controls, values: { fill: "#C0362C", wide: true } })?.values).toEqual({
      radius: 8,
      tone: "primary",
      fill: "#C0362C",
      wide: true,
    });
  });

  it("limits a declaration to 64 controls, 65,536 characters of controls and 524,288 in all", () => {
    const many = (count: number) => Array.from({ length: count }, (_, i) => ({ ...wide, key: `k${i}` }));
    expect(parse({ controls: many(MAX_CONTROLS) })?.controls).toHaveLength(64);
    expect(parse({ controls: many(MAX_CONTROLS + 1) })).toBeNull();
    const spare = 65_536 - JSON.stringify([{ ...wide, note: "" }]).length;
    expect(parse({ controls: [{ ...wide, note: "a".repeat(spare) }] })).not.toBeNull();
    expect(parse({ controls: [{ ...wide, note: "a".repeat(spare + 1) }] })).toBeNull();
    const json = JSON.stringify({ controls });
    expect(parseCardProps(json.padEnd(524_288))).not.toBeNull();
    expect(parseCardProps(json.padEnd(524_289))).toBeNull();
  });

  it.each([
    ["a missing declaration", undefined],
    ["broken JSON", "{"],
    ["an array", "[]"],
    ["null", "null"],
    ["no controls", "{}"],
    ["controls that are not a list", '{"controls":{"length":1}}'],
    ["an empty list", '{"controls":[]}'],
    ["a duplicate key", JSON.stringify({ controls: [wide, wide] })],
    ["values that are not a map", JSON.stringify({ controls, values: [] })],
    ["a value for no control", JSON.stringify({ controls, values: { extra: 1 } })],
    ["a value that does not fit", JSON.stringify({ controls, values: { radius: 21 } })],
  ])("rejects %s", (_name, raw) => {
    expect(parseCardProps(raw)).toBeNull();
  });

  it.each([
    ["not an object", 1],
    ["a key that starts with a digit", { ...wide, key: "1a" }],
    ["a key with a space", { ...wide, key: "a b" }],
    ["a 41-character key", { ...wide, key: "a".repeat(41) }],
    ["a numeric key", { ...wide, key: 7 }],
    ["the constructor key", { ...wide, key: "constructor" }],
    ["the prototype key", { ...wide, key: "prototype" }],
    ["no label", { ...wide, label: undefined }],
    ["an empty label", { ...wide, label: "" }],
    ["an 81-character label", { ...wide, label: "a".repeat(81) }],
    ["an unknown type", { ...wide, type: "text" }],
    ["options that are not a list", { ...tone, options: "primary" }],
    ["33 options", { ...tone, options: ["primary", ...Array.from({ length: 32 }, (_, i) => `o${i}`)] }],
    ["an empty option", { ...tone, options: ["primary", ""] }],
    ["a repeated option", { ...tone, options: ["primary", "primary"] }],
    ["a range without a minimum", { ...range, min: null }],
    ["a range without a maximum", { ...range, max: null }],
    ["an empty range", { ...range, min: 8, max: 8 }],
    ["a reversed range", { ...range, min: 20, max: 0 }],
    ["an empty range at its default", { ...range, min: 8, max: 8, default: 8 }],
    ["a zero step", { ...range, step: 0 }],
    ["a default that is an object", { ...range, default: { toString: null } }],
    ["a negative step", { ...range, step: -1 }],
    ["a text step", { ...range, step: "1" }],
    ["a default outside the range", { ...range, default: 21 }],
    ["a short hex default", { ...fill, default: "#fff" }],
  ])("rejects a control with %s", (_name, control) => {
    expect(withControl(control)).toBeNull();
  });

  it.each([
    ["a 40-character key", { ...wide, key: "a".repeat(40) }],
    ["an 80-character label", { ...wide, label: "a".repeat(80) }],
    ["32 options", { ...tone, options: ["primary", ...Array.from({ length: 31 }, (_, i) => `o${i}`)] }],
    ["a fractional step", { ...range, step: 0.1, default: 0.3 }],
  ])("accepts a control with %s", (_name, control) => {
    expect(withControl(control)).not.toBeNull();
  });

  it.each<[Control, ReadonlyArray<unknown>, ReadonlyArray<unknown>]>([
    [range, [0, 20, 7], [-1, 21, 7.5, 1e-7, "7", null, Number.NaN]],
    [{ ...range, min: 1, step: 3 }, [1, 4, 19], [2, 20]],
    [tone, ["danger"], ["other", 1, undefined]],
    [fill, ["#abcdef", "#ABCDEF"], ["abcdef", "#abcde", "#abcdeg", "#abcdef0", "x#abcdef", 1]],
    [wide, [true, false], [0, "true", null]],
  ])("fits values to the $type control", (control, fits, misfits) => {
    expect(fits.filter((value) => !fitsControl(control, value))).toEqual([]);
    expect(misfits.filter((value) => fitsControl(control, value))).toEqual([]);
  });

  it("caps a values map and checks its keys and value types", () => {
    const keyed = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, i]));
    expect(isPropValues(keyed(64))).toBe(true);
    expect(isPropValues(keyed(65))).toBe(false);
    expect(isPropValues({ a: true, b: "x", c: 1.5 })).toBe(true);
    for (const bad of [null, [], "x", { "1a": 1 }, { a: null }, { a: {} }, { a: "" }]) {
      expect(isPropValues(bad)).toBe(false);
    }
  });
});

describe("domain/card-props declarations in HTML", () => {
  it("finds one declaration with its attributes in either order", () => {
    expect(cardPropsIn(main.content)?.values).toEqual(mainValues);
    const type = "type='application/json'";
    for (const attributes of [`${type}\n  id='draugh-props'`, `id='draugh-props'\n  ${type}`]) {
      const spaced = `<script  ${attributes} >${JSON.stringify({ controls })}</script >`;
      expect(cardPropsIn(spaced)?.controls).toEqual(controls);
    }
    expect(cardPropsIn("<p>plain</p>")).toBeNull();
    expect(cardPropsIn(main.content + main.content)).toBeNull();
    expect(cardPropsIn(declare({ controls: [] }))).toBeNull();
  });

  it("reads past an unclosed declaration only once", () => {
    const open = '<script type="application/json" id="draugh-props">';
    const flood = open.repeat(Math.floor((2 * 1024 * 1024) / open.length));
    const started = performance.now();
    expect(cardPropsIn(flood)).toBeNull();
    expect(cardPropsIn(`${flood}</script>`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(cardPropsIn(main.content + open)?.values).toEqual(mainValues);
  });

  it("rewrites only the values of the declaration it was shown", () => {
    const spec = parse({ controls, values: { radius: 4 } })!;
    const next = { ...mainValues, tone: "danger" };
    expect(updateProps(main.content, spec, next)).toBe(declare({ controls, values: next }));
    expect(updateProps(main.content, { ...spec, values: next }, next)).toBeNull();
    expect(updateProps(main.content, spec, { ...next, radius: 99 })).toBeNull();
    expect(updateProps("<p>plain</p>", spec, next)).toBeNull();
  });
});

describe("domain/card-props instances", () => {
  const ref = { source: "button", values: { tone: "danger" } };

  it("round-trips an instance reference and escapes the script end tag", () => {
    expect(instanceContent(ref)).toBe(
      '<script type="application/json" id="draugh-instance">{"source":"button","values":{"tone":"danger"}}</script>\n',
    );
    expect(parseInstance(instanceContent(ref))).toEqual(ref);
    const spaced = `\n <script  type='application/json'\n  id='draugh-instance' >${JSON.stringify(ref)}</script > \n`;
    expect(parseInstance(spaced)).toEqual(ref);
    const hostile = { source: "button", values: { tone: "</script><b>" } };
    expect(instanceContent(hostile).match(/<\/script/g)).toHaveLength(1);
    expect(parseInstance(instanceContent(hostile))).toEqual(hostile);
    expect(parseInstance('<script type="application/json" id="draugh-instance">{"source":"button"}</script>')).toEqual({
      source: "button",
      values: {},
    });
  });

  it.each([
    ["ordinary HTML", "<p>hi</p>"],
    ["markup before the reference", `<p>hi</p>${instanceContent(ref)}`],
    ["markup after the reference", `${instanceContent(ref)}<p>hi</p>`],
    ["broken JSON", '<script type="application/json" id="draugh-instance">{</script>'],
    ["no source", '<script type="application/json" id="draugh-instance">{"values":{}}</script>'],
    ["invalid values", '<script type="application/json" id="draugh-instance">{"source":"a","values":[]}</script>'],
  ])("does not read %s as an instance", (_name, content) => {
    expect(parseInstance(content)).toBeNull();
  });

  it("renders the source with its own values, then the instance's", () => {
    const html = renderInstance(ref, main);
    expect(html).toContain("<button>Go</button>");
    expect(cardPropsIn(html)).toEqual({
      controls,
      values: { ...mainValues, tone: "danger" },
      component: { id: "button", title: "Button", rev: 3, values: mainValues, overrides: { tone: "danger" } },
    });
  });

  it.each([
    ["long options", "a"],
    ["options that grow when escaped", "<"],
  ])("resolves and saves the largest source with %s", (_name, char) => {
    const options = Array.from({ length: 12 }, (_, i) => char.repeat(68) + String(i).padStart(2, "0"));
    const many = Array.from({ length: MAX_CONTROLS }, (_, i) => ({
      ...tone,
      key: `k${i}`,
      options,
      default: options[0],
    }));
    const spare = 65_536 - JSON.stringify(many).length - ',"note":""'.length;
    const json = JSON.stringify({ controls: [{ ...many[0], note: "a".repeat(spare) }, ...many.slice(1)] });
    const content = `<script type="application/json" id="draugh-props">${json}</script>`;
    const values = Object.fromEntries(many.map(({ key }) => [key, options[11]!]));
    expect(cardPropsIn(content)).not.toBeNull();
    const html = renderInstance({ source: "button", values }, { ...main, content });
    expect(cardPropsIn(html)).toMatchObject({ values, component: { overrides: values } });
    const saved = updateProps(content, cardPropsIn(content)!, values)!;
    expect(cardPropsIn(saved)?.values).toEqual(values);
    expect(cardPropsIn(renderInstance({ source: "button", values }, { ...main, content: saved }))).toMatchObject({
      values,
    });
  });

  it("follows a source edit and keeps the instance's own values", () => {
    const edited = { ...main, rev: 4, content: declare({ controls, values: { radius: 12, tone: "primary" } }) };
    expect(instanceProps(ref, edited)).toMatchObject({
      values: { radius: 12, tone: "danger" },
      component: { rev: 4 },
    });
  });

  it("falls back to the source for a removed control or an invalid value, and keeps the stored value", () => {
    const stored = { source: "button", values: { tone: "danger", gone: 1, radius: 7 } };
    const edited = {
      ...main,
      content: declare({ controls: [range, { ...tone, options: ["primary", "quiet"] }], values: { radius: 4 } }),
    };
    const props = instanceProps(stored, edited)!;
    expect(props.values).toEqual({ radius: 7, tone: "primary" });
    expect(props.component?.overrides).toEqual(stored.values);
    expect(misfitKeys(props.controls, stored.values)).toEqual(["tone", "gone"]);
  });

  it("explains a source that is missing, not HTML, or an instance itself", () => {
    for (const source of [null, { ...main, kind: "md" }, { ...main, content: instanceContent(ref) }]) {
      expect(renderInstance(ref, source)).toContain("main component is not on the board");
    }
    expect(instanceProps(ref, null)).toBeNull();
  });

  it("renders a source without valid controls as it is", () => {
    const plain = { ...main, content: "<p>No controls now</p>" };
    expect(renderInstance(ref, plain)).toBe("<p>No controls now</p>");
    expect(instanceProps(ref, plain)).toBeNull();
  });

  it("uses the control default when neither side has a value", () => {
    expect(resolveValues([range], {}, {})).toEqual({ radius: 8 });
    expect(resolveValues([{ ...range, key: "toString" }], {}, {})).toEqual({ toString: 8 });
  });

  it("ignores a malformed component link", () => {
    const link = { id: "button", title: "Button", rev: 3, values: {}, overrides: {} };
    expect(parse({ controls, component: link })?.component).toEqual(link);
    expect(parse({ controls, component: { ...link, rev: 1 } })?.component?.rev).toBe(1);
    for (const bad of [null, { ...link, id: 1 }, { ...link, title: 1 }, { ...link, rev: 0 }]) {
      expect(parse({ controls, component: bad })).not.toHaveProperty("component");
    }
    for (const bad of [
      { ...link, values: [] },
      { ...link, overrides: [] },
    ]) {
      expect(parse({ controls, component: bad })).not.toHaveProperty("component");
    }
  });
});
