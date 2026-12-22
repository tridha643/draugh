export const MAX_CONTROLS = 64;
const MAX_CONTROLS_CHARS = 65_536;
// why: Draugh rewrites a declaration to save or resolve it, which escapes each "<" to six characters and adds up to three maps of 64 values.
const MAX_DECLARATION_CHARS = 8 * MAX_CONTROLS_CHARS;

type PropValue = number | string | boolean;
export type PropValues = Readonly<Record<string, PropValue>>;

export type Control = { readonly key: string; readonly label: string } & (
  | {
      readonly type: "range";
      readonly min: number;
      readonly max: number;
      readonly step?: number;
      readonly default: number;
    }
  | { readonly type: "toggle"; readonly default: boolean }
  | { readonly type: "select"; readonly options: ReadonlyArray<string>; readonly default: string }
  | { readonly type: "color"; readonly default: string }
);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";
const isFlag = (v: unknown): v is boolean => typeof v === "boolean";
const isShortText = (v: unknown): v is string => isText(v) && v.length !== 0 && v.length <= 80;
const isKey = (v: unknown): v is string =>
  isText(v) && /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(v) && v !== "constructor" && v !== "prototype";

export const isPropValues = (v: unknown): v is PropValues =>
  isRecord(v) &&
  Object.keys(v).length <= MAX_CONTROLS &&
  Object.entries(v).every(([key, x]) => isKey(key) && (isFlag(x) || isShortText(x) || Number.isFinite(x)));

const fitsRange = ({ min, max, step = 1 }: Extract<Control, { type: "range" }>, v: unknown): boolean => {
  if (!Number.isFinite(v)) return false;
  const ticks = (Number(v) - min) / step;
  return Number(v) >= min && Number(v) <= max && Math.abs(ticks - Math.round(ticks)) < 1e-7;
};

export const fitsControl = (c: Control, v: unknown): v is PropValue => {
  switch (c.type) {
    case "toggle":
      return isFlag(v);
    case "select":
      return isText(v) && c.options.includes(v);
    case "color":
      return isText(v) && /^#[0-9a-f]{6}$/i.test(v);
    case "range":
      return fitsRange(c, v);
  }
};

const isOptions = (v: unknown): boolean =>
  Array.isArray(v) && v.length <= 32 && v.every(isShortText) && new Set(v).size === v.length;

const isSpan = (min: unknown, max: unknown, step: unknown): boolean =>
  Number.isFinite(min) &&
  Number.isFinite(max) &&
  min !== max &&
  (step === undefined || (Number.isFinite(step) && Number(step) > 0));

const isControl = (c: unknown): c is Control => {
  if (!isRecord(c) || !isKey(c["key"]) || !isShortText(c["label"])) return false;
  switch (c["type"]) {
    case "select":
      return isOptions(c["options"]);
    case "range":
      return isSpan(c["min"], c["max"], c["step"]);
    // why: isControls also checks each default, and no default fits an unknown type.
    default:
      return true;
  }
};

const isControls = (v: unknown): v is ReadonlyArray<Control> =>
  Array.isArray(v) &&
  v.length !== 0 &&
  v.length <= MAX_CONTROLS &&
  v.every(isControl) &&
  new Set(v.map((c) => c.key)).size === v.length &&
  v.every((c) => fitsControl(c, c.default));

export const defaultValues = (controls: ReadonlyArray<Control>): PropValues =>
  Object.fromEntries(controls.map((c) => [c.key, c.default]));

const own = (values: PropValues, key: string): PropValue | undefined =>
  Object.hasOwn(values, key) ? values[key] : undefined;

// why: an override that no longer fits stays stored but falls back to the main value, so undoing the main edit brings it back.
export const resolveValues = (controls: ReadonlyArray<Control>, base: PropValues, overrides: PropValues): PropValues =>
  Object.fromEntries(
    controls.map((c) => {
      const value = own(overrides, c.key);
      return [c.key, fitsControl(c, value) ? value : (own(base, c.key) ?? c.default)];
    }),
  );

export const misfitKeys = (controls: ReadonlyArray<Control>, values: PropValues): ReadonlyArray<string> =>
  Object.entries(values).flatMap(([key, value]) =>
    controls.some((c) => c.key === key && fitsControl(c, value)) ? [] : [key],
  );

interface ComponentLink {
  readonly id: string;
  readonly title: string;
  readonly rev: number;
  readonly values: PropValues;
  readonly overrides: PropValues;
}

export interface CardProps {
  readonly controls: ReadonlyArray<Control>;
  readonly values: PropValues;
  readonly component?: ComponentLink;
}

const isRev = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 1;

const isComponentLink = (v: unknown): v is ComponentLink =>
  isRecord(v) &&
  isText(v["id"]) &&
  isText(v["title"]) &&
  isRev(v["rev"]) &&
  isPropValues(v["values"]) &&
  isPropValues(v["overrides"]);

const parseRecord = (raw: string): Record<string, unknown> | null => {
  try {
    const json: unknown = JSON.parse(raw);
    return isRecord(json) ? json : null;
  } catch {
    return null;
  }
};

export const parseCardProps = (raw: unknown): CardProps | null => {
  if (!isText(raw) || raw.length > MAX_DECLARATION_CHARS) return null;
  const spec = parseRecord(raw);
  if (spec === null) return null;
  const { controls, values = {}, component } = spec;
  if (!isControls(controls) || JSON.stringify(controls).length > MAX_CONTROLS_CHARS) return null;
  if (!isPropValues(values) || misfitKeys(controls, values).length !== 0) return null;
  return {
    controls,
    values: resolveValues(controls, {}, values),
    ...(isComponentLink(component) ? { component } : {}),
  };
};

export const scriptJson = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

const PROPS_OPEN_RE =
  /<script\s+(?:type=["']application\/json["']\s+id=["']draugh-props["']|id=["']draugh-props["']\s+type=["']application\/json["'])\s*>/gi;
const SCRIPT_END_RE = /<\/script\s*>/gi;

const findFrom = (pattern: RegExp, content: string, from: number): RegExpExecArray | null => {
  pattern.lastIndex = from;
  return pattern.exec(content);
};

// why: one pattern for the whole block rescans to the end of the Card for every opening tag that is never closed.
const nextDeclaration = (content: string, from: number) => {
  const open = findFrom(PROPS_OPEN_RE, content, from);
  if (open === null) return null;
  const start = open.index + open[0].length;
  const end = findFrom(SCRIPT_END_RE, content, start)?.index;
  return end === undefined ? null : { start, end };
};

export const findDeclaration = (content: string) => {
  const found = nextDeclaration(content, 0);
  if (found === null || nextDeclaration(content, found.end) !== null) return null;
  const { start, end } = found;
  const spec = parseCardProps(content.slice(start, end));
  return spec && { spec, replace: (json: string) => content.slice(0, start) + json + content.slice(end) };
};

export const cardPropsIn = (content: string): CardProps | null => findDeclaration(content)?.spec ?? null;

export const updateProps = (content: string, expected: CardProps, values: PropValues): string | null => {
  const found = findDeclaration(content);
  if (found === null || JSON.stringify(found.spec) !== JSON.stringify(expected)) return null;
  const next = scriptJson({ controls: expected.controls, values });
  return parseCardProps(next) === null ? null : found.replace(next);
};

export interface InstanceRef {
  readonly source: string;
  readonly values: PropValues;
}

const INSTANCE_RE =
  /^\s*<script\s+type=["']application\/json["']\s+id=["']draugh-instance["']\s*>([^<]*)<\/script\s*>\s*$/i;

export const parseInstance = (content: string): InstanceRef | null => {
  const ref = parseRecord(String(INSTANCE_RE.exec(content)?.[1]));
  if (ref === null) return null;
  const { source, values = {} } = ref;
  return isText(source) && isPropValues(values) ? { source, values } : null;
};

export const instanceContent = ({ source, values }: InstanceRef): string =>
  `<script type="application/json" id="draugh-instance">${scriptJson({ source, values })}</script>\n`;
