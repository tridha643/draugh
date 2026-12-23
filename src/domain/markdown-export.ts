import { Option, Schema } from "effect";
import type { CardKind } from "./card-meta.ts";

export interface MarkdownCard {
  readonly kind: CardKind;
  readonly title: string;
  readonly content: string;
}

interface MarkdownExportOptions {
  readonly liveUrl: string;
}

export const HTML_SUMMARY_CHARS = 600;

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

const altText = (text: string): string => text.replace(/[[\]]/g, "");

const imageBlock = (card: MarkdownCard): string =>
  Option.match(decodeImage(card.content), {
    onNone: () => fence(card.content, "json"),
    onSome: ({ url, alt }) => `![${altText(alt === undefined || alt === "" ? card.title : alt)}](${url})`,
  });

type Flatten = (card: MarkdownCard, opts: MarkdownExportOptions) => ReadonlyArray<string>;

const heading = (card: MarkdownCard): string => `## ${card.title}`;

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
} satisfies Record<CardKind, Flatten>;

export const cardMarkdown = (card: MarkdownCard, opts: MarkdownExportOptions): string => {
  const blocks = FLATTEN[card.kind](card, opts)
    .map((block) => block.trim())
    .filter((block) => block !== "");
  return `${blocks.join("\n\n")}\n`;
};
