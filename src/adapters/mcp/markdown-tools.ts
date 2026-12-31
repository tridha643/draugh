import { Schema } from "effect";
import { BaseVersion } from "../../domain/board-ids.ts";
import { BlockIndex, MarkdownEdit } from "../../domain/markdown-edit.ts";
import { withCardDiagnostics } from "../card-render/markdown-card.ts";
import { defineBoardTool, LOCAL_UPDATE, READ_ONLY } from "./tool-definition.ts";
import { cardNotFound, jsonResult, requireFound } from "./tool-output.ts";
import { CardIdArg, IdempotencyKeyArg, OptionalBoardId } from "./tool-schemas.ts";

export const readMarkdownBlocksTool = defineBoardTool({
  name: "read_markdown_blocks",
  title: "Read Markdown blocks",
  description:
    "Read up to 32 top-level blocks of an md card with zero-based indices, totalBlocks and baseVersion. Continue at nextStart. For truncated text use read_card with raw=true.",
  scope: "read",
  hints: READ_ONLY,
  input: Schema.Struct({ boardId: OptionalBoardId, id: CardIdArg, start: Schema.optionalKey(BlockIndex) }),
  run: async ({ id, start }, h, caller) =>
    jsonResult(requireFound(await h.getMarkdownBlocks(id, start ?? 0, caller), cardNotFound(id))),
});

export const editMarkdownBlockTool = defineBoardTool({
  name: "edit_markdown_block",
  title: "Edit Markdown block",
  description:
    "Use zero-based indices and baseVersion from read_markdown_blocks. Insert Markdown or copy a same-board card before index (totalBlocks appends). Replace or delete at index, or move to final index 'to'. Re-read after edits because Markdown can split or merge blocks. Reuse idempotencyKey only for identical retries.",
  scope: "edit",
  hints: LOCAL_UPDATE,
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: CardIdArg,
    edit: MarkdownEdit,
    baseVersion: BaseVersion,
    idempotencyKey: IdempotencyKeyArg,
  }),
  recover: {
    conflict: "Call read_markdown_blocks again and retry with current indices, baseVersion and a fresh idempotencyKey.",
  },
  run: async ({ id, edit, ...req }, h, caller) =>
    jsonResult(await h.putCard(id, { ...req, kind: "md", content: edit }, caller, withCardDiagnostics)),
});
