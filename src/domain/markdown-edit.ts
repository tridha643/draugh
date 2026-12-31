import { GFM, parser } from "@lezer/markdown";
import { Schema } from "effect";
import { CardId } from "./board-ids.ts";
import { PART_TEXT_CAP } from "./limits.ts";
import { blockReader, joinMarkdown, moveBlock, type MarkdownBlock } from "./markdown-blocks.ts";
import type { CardDetailView } from "./views.ts";

export const BlockIndex = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));
export const MarkdownEdit = Schema.Union([
  Schema.Struct({ op: Schema.Literals(["insert", "replace"]), index: BlockIndex, text: Schema.String }),
  Schema.Struct({ op: Schema.Literal("insert_card"), index: BlockIndex, cardId: CardId }),
  Schema.Struct({ op: Schema.Literal("delete"), index: BlockIndex }),
  Schema.Struct({ op: Schema.Literal("move"), index: BlockIndex, to: BlockIndex }),
]);

export const markdownBlocks = blockReader(parser.configure(GFM));

export function markdownPage({ id, rev, baseVersion, content }: CardDetailView, start: number) {
  const all = markdownBlocks(content);
  const blocks = all.slice(start, start + 32).map(({ text }, i) => ({
    index: start + i,
    text: text.slice(0, PART_TEXT_CAP),
    truncated: text.length > PART_TEXT_CAP,
  }));
  const next = start + blocks.length;
  return { id, rev, baseVersion, totalBlocks: all.length, blocks, nextStart: next < all.length ? next : null };
}

function applyBlockEdit(blocks: readonly MarkdownBlock[], edit: typeof MarkdownEdit.Type, copied?: string) {
  const { index, op } = edit;
  if (op === "move") {
    if (edit.to >= blocks.length) return { error: "Move destination out of range." };
    return { blocks: moveBlock(blocks, index, edit.to > index ? edit.to + 1 : edit.to) };
  }
  if (op === "delete") return { blocks: blocks.toSpliced(index, 1) };
  const text = op === "insert_card" ? copied : edit.text;
  if (!text?.trim()) return { error: "Provide nonempty Markdown or a valid source card." };
  return { blocks: blocks.toSpliced(index, op === "replace" ? 1 : 0, { text }) };
}

export function editMarkdown(source: string, edit: typeof MarkdownEdit.Type, copied?: string) {
  const blocks = markdownBlocks(source);
  const inserting = edit.op === "insert" || edit.op === "insert_card";
  if (edit.index > blocks.length || (!inserting && edit.index === blocks.length))
    return { error: "Block index out of range." };
  const result = applyBlockEdit(blocks, edit, copied);
  return result.error !== undefined ? { error: result.error } : { content: joinMarkdown(source, result.blocks) };
}
