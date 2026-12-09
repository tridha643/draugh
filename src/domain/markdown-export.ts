import { Option, Schema } from "effect";
import type { CardKind } from "./board.ts";

/** The card fields `GET /v1/cards/:id/markdown` flattens. */
export interface MarkdownCard {
  readonly kind: CardKind;
  readonly title: string;
  readonly content: string;
}

export interface MarkdownExportOptions {
  /** Absolute `/s/:id` URL an `html` card links back to, because markup has no Markdown form. */
  readonly liveUrl: string;
}

/** Longest text summary an `html` card contributes, in chars. */
export const HTML_SUMMARY_CHARS = 600;

/** The opening fence must be longer than any backtick run inside the body. */
const fence = (body: string, info: string): string => {
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((run) => run[0].length));
  const ticks = "`".repeat(Math.max(3, longest + 1));
  return `${ticks}${info}\n${body.replace(/\n+$/, "")}\n${ticks}`;
};

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&nbsp;", " "],
]);

/** Visible text of an HTML card: scripts, styles, and tags dropped, whitespace collapsed. */
const htmlText = (html: string): string =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES.get(entity) ?? entity)
    .replace(/\s+/g, " ")
    .trim();

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const htmlNote = (content: string): string => {
  const summary = clip(htmlText(content), HTML_SUMMARY_CHARS);
  return summary === "" ? "_Live HTML card with no text content._" : `> ${summary}`;
};

const decodeImage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ url: Schema.String, alt: Schema.optionalKey(Schema.String) })),
);

/** Square brackets would end the image's alt text early. */
const altText = (text: string): string => text.replace(/[[\]]/g, "");

const imageBlock = (card: MarkdownCard): string =>
  Option.match(decodeImage(card.content), {
    onNone: () => fence(card.content, "json"),
    onSome: ({ url, alt }) => `![${altText(alt === undefined || alt === "" ? card.title : alt)}](${url})`,
  });

const decodeXPost = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      url: Schema.String,
      authorHandle: Schema.NullOr(Schema.String),
      authorName: Schema.NullOr(Schema.String),
      text: Schema.NullOr(Schema.String),
      articleMarkdown: Schema.NullOr(Schema.String),
      quoteText: Schema.NullOr(Schema.String),
      mediaUrls: Schema.Array(Schema.String),
      thread: Schema.Array(Schema.Struct({ authorHandle: Schema.NullOr(Schema.String), text: Schema.String })),
    }),
  ),
);

const handleOf = (handle: string | null): string => `@${handle ?? "unknown"}`;

const blockquote = (text: string): string =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const xPostBlocks = (card: MarkdownCard): ReadonlyArray<string | null> =>
  Option.match(decodeXPost(card.content), {
    onNone: () => [fence(card.content, "json")],
    onSome: (post) => [
      `**${post.authorName ?? "Unknown"}** (${handleOf(post.authorHandle)}) · [View on X](${post.url})`,
      post.text,
      post.quoteText === null ? null : blockquote(post.quoteText),
      post.articleMarkdown,
      ...post.thread.map((reply) => `**${handleOf(reply.authorHandle)}**: ${reply.text}`),
      ...post.mediaUrls.map((url) => `![media](${url})`),
    ],
  });

type Flatten = (card: MarkdownCard, opts: MarkdownExportOptions) => ReadonlyArray<string | null>;

const heading = (card: MarkdownCard): string => `## ${card.title}`;

/** A `md` card is already the document; every other kind gets its title as a heading. */
const FLATTEN = {
  md: (card) => [card.content],
  diff: (card) => [heading(card), fence(card.content, "diff")],
  code: (card) => [heading(card), fence(card.content, "")],
  terminal: (card) => [heading(card), fence(card.content, "text")],
  json: (card) => [heading(card), fence(card.content, "json")],
  trace: (card) => [heading(card), fence(card.content, "json")],
  shader: (card) => [heading(card), fence(card.content, "glsl")],
  html: (card, opts) => [heading(card), `[Open live card](${opts.liveUrl})`, htmlNote(card.content)],
  image: (card) => [heading(card), imageBlock(card)],
  "x-post": (card) => [heading(card), ...xPostBlocks(card)],
} satisfies Record<CardKind, Flatten>;

/** Portable Markdown for one card: blank-line separated blocks ending in one newline. */
export const cardMarkdown = (card: MarkdownCard, opts: MarkdownExportOptions): string => {
  const blocks = FLATTEN[card.kind](card, opts)
    .map((block) => (block ?? "").trim())
    .filter((block) => block !== "");
  return `${blocks.join("\n\n")}\n`;
};
