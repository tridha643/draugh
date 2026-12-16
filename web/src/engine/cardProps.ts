import { isObj } from "./loose";

type Control = { key: string; label: string } & (
  | { type: "range"; min: number; max: number; step?: number; default: number }
  | { type: "toggle"; default: boolean }
  | { type: "select"; options: string[]; default: string }
);

export type PropValues = Readonly<Record<string, number | string | boolean>>;

export interface CardProps {
  readonly controls: readonly Control[];
  readonly values: PropValues;
}

const safeKey = (key: string) =>
  /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(key) && key !== "constructor" && key !== "prototype";
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const shortText = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 80;

function validValue(c: Control, v: unknown): boolean {
  switch (c.type) {
    case "toggle":
      return typeof v === "boolean";
    case "select":
      return typeof v === "string" && c.options.includes(v);
    case "range": {
      if (!finite(v) || v < c.min || v > c.max) return false;
      const ticks = (v - c.min) / (c.step ?? 1);
      return Math.abs(ticks - Math.round(ticks)) < 1e-7;
    }
  }
}

function isControl(c: unknown): c is Control {
  if (!isObj(c) || typeof c.key !== "string" || !safeKey(c.key) || !shortText(c.label)) return false;
  switch (c.type) {
    case "toggle":
      return typeof c.default === "boolean";
    case "select":
      return (
        Array.isArray(c.options) &&
        c.options.length <= 32 &&
        c.options.every(shortText) &&
        new Set(c.options).size === c.options.length &&
        shortText(c.default) &&
        c.options.includes(c.default)
      );
    case "range":
      return (
        finite(c.min) &&
        finite(c.max) &&
        c.min < c.max &&
        (c.step === undefined || (finite(c.step) && c.step > 0)) &&
        finite(c.default)
      );
    default:
      return false;
  }
}

export function parseCardProps(raw: unknown): CardProps | null {
  if (typeof raw !== "string" || raw.length > 16384) return null;
  let spec: unknown;
  try {
    spec = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(spec)) return null;
  const { controls, values = {} } = spec;
  if (!Array.isArray(controls) || !controls.length || controls.length > 16 || !controls.every(isControl)) return null;
  if (!isObj(values) || Array.isArray(values) || new Set(controls.map((c) => c.key)).size !== controls.length)
    return null;
  if (Object.keys(values).some((key) => !controls.some((c) => c.key === key))) return null;
  const resolved = Object.fromEntries(
    controls.map((c) => [c.key, Object.hasOwn(values, c.key) ? values[c.key] : c.default]),
  );
  if (!controls.every((c) => validValue(c, c.default) && validValue(c, resolved[c.key]))) return null;
  return { controls, values: resolved as PropValues };
}

export function parsePropView(v: unknown) {
  if (
    !isObj(v) ||
    !finite(v.rev) ||
    !Number.isSafeInteger(v.rev) ||
    v.rev < 1 ||
    !isObj(v.props) ||
    Array.isArray(v.props)
  )
    return undefined;
  const entries = Object.entries(v.props);
  if (
    !entries.length ||
    entries.length > 16 ||
    !entries.every(([k, x]) => safeKey(k) && (finite(x) || shortText(x) || typeof x === "boolean"))
  )
    return undefined;
  return { rev: v.rev, props: v.props as PropValues };
}

// Never write HTML supplied by an iframe. Patch only a single declaration from the versioned Card body.
export function updateProps(content: string, expected: CardProps, values: PropValues): string | null {
  const script =
    /<script\s+(?:type=["']application\/json["']\s+id=["']draugh-props["']|id=["']draugh-props["']\s+type=["']application\/json["'])\s*>(.*?)<\/script\s*>/gis;
  const [match, duplicate] = content.matchAll(script);
  if (!match || duplicate || JSON.stringify(parseCardProps(match[1])) !== JSON.stringify(expected)) return null;
  const replacement = JSON.stringify({ controls: expected.controls, values }).replaceAll("<", "\\u003c");
  if (!parseCardProps(replacement)) return null;
  const start = match.index! + match[0].indexOf(">") + 1;
  return content.slice(0, start) + replacement + content.slice(start + match[1]!.length);
}
