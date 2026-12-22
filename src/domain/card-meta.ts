import { createHash } from "node:crypto";
import { Schema } from "effect";
import { CARD_KINDS } from "./board-values.ts";
import { CardId, type InstanceId, parseCardId } from "./board-ids.ts";
import { parseInstance } from "./card-props.ts";

export const CardKind = Schema.Literals(CARD_KINDS);
export type CardKind = typeof CardKind.Type;

export const HTML_KITS = ["issues", "slides"] as const;
const HtmlKit = Schema.Literals(HTML_KITS);
export type HtmlKit = typeof HtmlKit.Type;
export const HtmlKits = Schema.Array(HtmlKit);

export const resolveCardTitle = (id: CardId, title: string | undefined, current: string | undefined): string =>
  title ?? current ?? id;

export const resolveComponent = (kind: CardKind, content: string): CardId | undefined =>
  kind === "html" ? (parseCardId(parseInstance(content)?.source ?? "") ?? undefined) : undefined;

export const resolveCardKits = (
  kind: CardKind,
  next: ReadonlyArray<HtmlKit> | undefined,
  current: ReadonlyArray<HtmlKit> | undefined,
): ReadonlyArray<HtmlKit> | undefined => {
  if (kind !== "html") return undefined;
  const chosen = next ?? current;
  if (chosen === undefined || chosen.length === 0) return undefined;
  return [...new Set(chosen)];
};

export const DIFF_LAYOUTS = ["unified", "split"] as const;
export type DiffLayout = (typeof DIFF_LAYOUTS)[number];

const LANGUAGE_RE = /^[a-z0-9][a-z0-9+#._-]{0,39}$/i;
const metaFields = {
  language: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isPattern(LANGUAGE_RE)))),
  filename: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isLengthBetween(1, 240)))),
  lineStart: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 })))),
  cols: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 20, maximum: 400 })))),
  diffLayout: Schema.optionalKey(Schema.Literals(DIFF_LAYOUTS)),
};

export const CardMeta = Schema.Struct(metaFields);
export type CardMeta = typeof CardMeta.Type;

const META_BY_KIND: ReadonlyMap<CardKind, (meta: CardMeta) => CardMeta> = new Map<
  CardKind,
  (meta: CardMeta) => CardMeta
>([
  [
    "code",
    Schema.decodeUnknownSync(
      Schema.Struct({ language: metaFields.language, filename: metaFields.filename, lineStart: metaFields.lineStart }),
    ),
  ],
  ["terminal", Schema.decodeUnknownSync(Schema.Struct({ cols: metaFields.cols }))],
  ["diff", Schema.decodeUnknownSync(Schema.Struct({ diffLayout: metaFields.diffLayout }))],
]);

export const resolveCardMeta = (
  kind: CardKind,
  next: CardMeta | undefined,
  current: CardMeta | undefined,
): CardMeta | undefined => {
  const pick = META_BY_KIND.get(kind);
  if (pick === undefined) return undefined;
  const kept = pick(next ?? current ?? {});
  return Object.keys(kept).length === 0 ? undefined : kept;
};

const CARD_EXTENSIONS = {
  html: "html",
  md: "md",
  diff: "diff",
  shader: "glsl",
  "x-post": "x.json",
  image: "image.json",
  code: "code.txt",
  terminal: "term.txt",
  json: "json",
  trace: "trace.json",
} satisfies Record<CardKind, string>;

const FORK_SUFFIX_CHARS = 6;

export const forkCardId = (source: CardId, author: string, idempotencyKey: string): CardId => {
  const hash = createHash("sha256")
    .update(`${author}\u0000${idempotencyKey}`)
    .digest("hex")
    .slice(0, FORK_SUFFIX_CHARS);
  const stem = source.slice(0, 64 - FORK_SUFFIX_CHARS - 1);
  return Schema.decodeSync(CardId)(`${stem}-${hash}`);
};

export const cardExtensionForKind = (kind: CardKind): string => CARD_EXTENSIONS[kind];
