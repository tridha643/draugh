import { Option, Schema } from "effect";

const normalizeNonEmpty = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

const EntityDataSchema = Schema.Struct({
  url: Schema.optional(Schema.NullOr(Schema.String)),
  markdown: Schema.optional(Schema.NullOr(Schema.String)),
  tweetId: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
});

const EntityValueSchema = Schema.Struct({
  type: Schema.optional(Schema.String),
  data: Schema.optional(Schema.NullOr(EntityDataSchema)),
});
type EntityValue = typeof EntityValueSchema.Type;

const EntityMapEntrySchema = Schema.Struct({
  key: Schema.Union([Schema.String, Schema.Number]),
  value: Schema.optional(EntityValueSchema),
  type: Schema.optional(Schema.String),
  data: Schema.optional(Schema.NullOr(EntityDataSchema)),
});

const EntityRangeSchema = Schema.Struct({
  key: Schema.Union([Schema.String, Schema.Number]),
  offset: Schema.optional(Schema.Number),
  length: Schema.optional(Schema.Number),
});

const ArticleBlockSchema = Schema.Struct({
  type: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  entityRanges: Schema.optional(Schema.Array(EntityRangeSchema)),
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ urls: Schema.optional(Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) }))) }),
    ),
  ),
});
type ArticleBlock = typeof ArticleBlockSchema.Type;

const ArticleSchema = Schema.Struct({
  title: Schema.optional(Schema.NullOr(Schema.String)),
  preview_text: Schema.optional(Schema.NullOr(Schema.String)),
  content: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        blocks: Schema.optional(Schema.Array(ArticleBlockSchema)),
        entityMap: Schema.optional(
          Schema.NullOr(
            Schema.Union([Schema.Array(EntityMapEntrySchema), Schema.Record(Schema.String, EntityValueSchema)]),
          ),
        ),
      }),
    ),
  ),
});
type RawArticle = typeof ArticleSchema.Type;

const buildEntityLookup = (rawMap: NonNullable<RawArticle["content"]>["entityMap"]): Map<string, EntityValue> => {
  const lookup = new Map<string, EntityValue>();
  if (rawMap === null || rawMap === undefined) return lookup;
  if (Array.isArray(rawMap)) {
    for (const entry of rawMap) lookup.set(String(entry.key), entry.value ?? { type: entry.type, data: entry.data });
    return lookup;
  }
  for (const [k, v] of Object.entries(rawMap)) lookup.set(k, v);
  return lookup;
};

const renderAtomicEntity = (entity: EntityValue, urls: string[]): string | null => {
  const md = normalizeNonEmpty(entity.data?.markdown);
  if (entity.type === "MARKDOWN") return md;
  const tweetId = entity.data?.tweetId;
  if (entity.type === "TWEET" && tweetId !== undefined && tweetId !== null) {
    const tweetUrl = `https://x.com/i/status/${String(tweetId)}`;
    urls.push(tweetUrl);
    return `[Embedded post: ${tweetUrl}]`;
  }
  return null;
};

const renderAtomicBlock = (block: ArticleBlock, lookup: Map<string, EntityValue>, urls: string[]): string[] => {
  const out: string[] = [];
  for (const range of block.entityRanges ?? []) {
    const entity = lookup.get(String(range.key));
    const rendered = entity === undefined ? null : renderAtomicEntity(entity, urls);
    if (rendered !== null) out.push(rendered);
  }
  return out;
};

interface LinkRange {
  readonly offset: number;
  readonly length: number;
  readonly url: string;
}

type EntityRange = NonNullable<ArticleBlock["entityRanges"]>[number];

const toLinkRange = (range: EntityRange, lookup: Map<string, EntityValue>): ReadonlyArray<LinkRange> => {
  const entity = lookup.get(String(range.key));
  const url = normalizeNonEmpty(entity?.data?.url);
  const length = range.length ?? 0;
  return entity?.type === "LINK" && url !== null && length > 0 ? [{ offset: range.offset ?? 0, length, url }] : [];
};

const applyInlineLinks = (block: ArticleBlock, lookup: Map<string, EntityValue>): string => {
  let text = block.text ?? "";
  const ranges = (block.entityRanges ?? []).flatMap((r) => toLinkRange(r, lookup)).sort((a, b) => b.offset - a.offset);
  for (const r of ranges) {
    text = `${text.slice(0, r.offset)}[${text.slice(r.offset, r.offset + r.length)}](${r.url})${text.slice(r.offset + r.length)}`;
  }
  return text.trim();
};

const BLOCK_PREFIX = new Map<string | undefined, string>([
  ["header-one", "# "],
  ["header-two", "## "],
  ["header-three", "### "],
  ["blockquote", "> "],
  ["unordered-list-item", "- "],
]);

const formatBlockLine = (blockType: string | undefined, text: string, orderedIndex: number): string => {
  if (blockType === "ordered-list-item") return `${orderedIndex}. ${text}`;
  const prefix = BLOCK_PREFIX.get(blockType);
  return prefix === undefined ? text : `${prefix}${text}`;
};

const collectBlockUrls = (block: ArticleBlock, urls: string[]): void => {
  for (const u of block.data?.urls ?? []) {
    const candidate = normalizeNonEmpty(u.text);
    if (candidate !== null && candidate.startsWith("http")) urls.push(candidate);
  }
};

const collectEntityLinkUrls = (lookup: Map<string, EntityValue>, urls: string[]): void => {
  for (const entity of lookup.values()) {
    const url = normalizeNonEmpty(entity.data?.url);
    if (entity.type === "LINK" && url !== null) urls.push(url);
  }
};

const renderBlocks = (
  blocks: ReadonlyArray<ArticleBlock>,
  lookup: Map<string, EntityValue>,
  urls: string[],
): string[] => {
  const lines: string[] = [];
  let orderedCounter = 0;
  for (const block of blocks) {
    const blockType = block.type;
    orderedCounter = blockType === "ordered-list-item" ? orderedCounter + 1 : 0;
    collectBlockUrls(block, urls);
    if (blockType === "atomic") {
      lines.push(...renderAtomicBlock(block, lookup, urls));
      continue;
    }
    const text = applyInlineLinks(block, lookup);
    if (text !== "") lines.push(formatBlockLine(blockType, text, orderedCounter));
  }
  return lines;
};

export interface RenderedArticle {
  readonly title: string | null;
  readonly markdown: string | null;
  readonly urls: ReadonlyArray<string>;
}

/** Draft.js X Article payload (FxTwitter `article`) to Markdown plus every outbound URL. */
export const renderArticleMarkdown = (articleInput: unknown): RenderedArticle => {
  const decoded = Schema.decodeUnknownOption(ArticleSchema)(articleInput);
  if (Option.isNone(decoded)) return { title: null, markdown: null, urls: [] };
  const article = decoded.value;
  const title = normalizeNonEmpty(article.title);
  const urls: string[] = [];
  const lookup = buildEntityLookup(article.content?.entityMap);
  collectEntityLinkUrls(lookup, urls);

  const blocks = article.content?.blocks ?? [];
  const lines = renderBlocks(blocks, lookup, urls);
  return { title, markdown: normalizeNonEmpty(lines.join("\n\n")) ?? normalizeNonEmpty(article.preview_text), urls };
};
