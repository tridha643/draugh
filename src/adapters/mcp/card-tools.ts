import { Schema } from "effect";
import {
  CardHistoryQuery,
  CreateInstancesRequest,
  ForkCardRequest,
  IngestXRequest,
  PatchFrameRequest,
  PutCardRequest,
  ReadCardOpts,
  RevertCardRequest,
} from "../../domain/api.ts";
import { parseTweetRef } from "../../domain/tweet-ref.ts";
import { withCardDiagnostics } from "../card-render/markdown-card.ts";
import {
  defineTool,
  READ_ONLY,
  defineBoardTool,
  LOCAL_UPDATE,
  OPEN_WORLD,
  DESTRUCTIVE,
  HUMAN_ONLY,
} from "./tool-definition.ts";
import { NoArgs, OptionalBoardId, CardIdArg, IdempotencyKeyArg } from "./tool-schemas.ts";
import { jsonResult, requireFound, cardNotFound, ToolError } from "./tool-output.ts";

export const getDesignGuideTool = defineTool({
  name: "get_design_guide",
  title: "Get design guide",
  description:
    "Read once before publishing. Choose a card or an editable frame. Includes worked Mermaid, HTML/SVG and Excalidraw or tldraw examples, arrow routing, annotations, fills, the built-in kit, four palettes and review.",
  hints: READ_ONLY,
  scope: "read",
  input: NoArgs,
  run: async (_args, h) => {
    const doc = await h.designGuide();
    return { text: doc.markdown, structured: doc };
  },
});

export const sendTestCardTool = defineBoardTool({
  name: "send_test_card",
  title: "Send test card",
  description:
    "Check write access by creating the welcome card on the target board. If it already exists, return it without overwriting it.",
  hints: LOCAL_UPDATE,
  scope: "write",
  input: Schema.Struct({ boardId: OptionalBoardId }),
  run: async (_args, h, caller) => jsonResult(await h.sendTestCard(caller)),
});

export const readCardTool = defineBoardTool({
  name: "read_card",
  title: "Read card",
  description: "Read a card and its baseVersion. If truncated, request raw=true before replacing the full body.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: CardIdArg,
    raw: ReadCardOpts.fields.raw.annotate({
      description: "Return the full content even past 8,000 characters. Use only when you must edit the whole body.",
      default: false,
    }),
  }),
  run: async (a, h, caller) => {
    const { id, ...opts } = a;
    return jsonResult(requireFound(await h.getCard(id, opts, caller), cardNotFound(id)));
  },
});

export const writeCardTool = defineBoardTool({
  name: "write_card",
  title: "Write card",
  description:
    "Write the full body or replace one exact passage. Use baseVersion=null to create, or the baseVersion from read_card to revise in place. Use a fresh idempotencyKey for each change and reuse it for identical retries. Omit frame for automatic placement on create. Give a child one edge from its parent. Returns metadata and userFeedback[].",
  hints: LOCAL_UPDATE,
  scope: "write-or-edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: CardIdArg,
    kind: PutCardRequest.fields.kind.annotate({ description: "Card kind; one primary artifact per card." }),
    content: PutCardRequest.fields.content.annotate({
      description:
        "For an update with read access, pass {oldText,newText} to replace one unique literal match. Otherwise send the full body as a string: HTML, Markdown, a unified diff or JSON {files:[{filename,before,after,language?}]}, source code, terminal output (ANSI colors kept), any JSON value for json cards, GLSL, or JSON for x-post, image ({url, alt, caption?}), and trace cards (trace: {title?, steps: [{kind, title, detail?, status?, tool?, timestamp?, durationMs?, cardId?}], assetUrl?}).",
    }),
    baseVersion: PutCardRequest.fields.baseVersion.annotate({
      description: "baseVersion from read_card for an update, or null to create a card that must not exist yet.",
    }),
    idempotencyKey: IdempotencyKeyArg,
    title: PutCardRequest.fields.title.annotate({ description: "Frame label shown above the card." }),
    commitMessage: PutCardRequest.fields.commitMessage.annotate({
      description: "Message for this revision.",
    }),
    frame: PutCardRequest.fields.frame.annotate({
      description:
        "Position and size in world units. Omit on create to let the server place the card, and on updates to keep its position. Omit w for the kind's default width and h to auto-fit height to content; heightMode 'fixed' keeps an explicit h.",
    }),
    edges: PutCardRequest.fields.edges.annotate({
      description:
        "This card's parent edge {from: parentId, to: id}; at most one parent, and it decides where a new card lands.",
    }),
    kits: PutCardRequest.fields.kits.annotate({
      description:
        "Opt-in Sideshow HTML component bundles ('issues', 'slides'). Omit on updates to keep existing kits, or pass [] to clear.",
    }),
    meta: PutCardRequest.fields.meta.annotate({
      description:
        "Render hints: code {language?, filename?, lineStart? (default 1)}, terminal {cols?}, diff {diffLayout?: 'unified' | 'split'}. Other kinds ignore it; omit on updates to keep the current hints.",
    }),
  }),
  recover: {
    conflict:
      "The card changed since you read it. Call read_card for the current baseVersion, re-apply your edit, and retry with a new idempotencyKey.",
  },
  run: async (a, h, caller) => {
    const { id, ...req } = a;
    return jsonResult(await h.putCard(id, req, caller, withCardDiagnostics));
  },
});

export const placeCardTool = defineBoardTool({
  name: "place_card",
  title: "Place card",
  description:
    "Move or resize a card, change its stacking order, or replace its lineage edges, without touching content. Omitted fields keep their current values. Returns the card write view plus userFeedback[].",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: CardIdArg,
    x: PatchFrameRequest.fields.x.annotate({ description: "Left edge in world units." }),
    y: PatchFrameRequest.fields.y.annotate({ description: "Top edge in world units." }),
    w: PatchFrameRequest.fields.w.annotate({ description: "Width in world units." }),
    h: PatchFrameRequest.fields.h.annotate({
      description: "Height in world units; locks the height (heightMode 'fixed') unless heightMode is passed.",
    }),
    heightMode: PatchFrameRequest.fields.heightMode.annotate({
      description: "'auto' sizes the height to the card's content; 'fixed' keeps h.",
    }),
    zIndex: PatchFrameRequest.fields.zIndex.annotate({ description: "Stacking order; higher draws on top." }),
    edges: PatchFrameRequest.fields.edges.annotate({ description: "Replacement lineage edges for this card." }),
  }),
  run: async (a, h, caller) => {
    const { id, ...req } = a;
    return jsonResult(requireFound(await h.patchCardFrame(id, req, caller), cardNotFound(id)));
  },
});

export const cardHistoryTool = defineBoardTool({
  name: "card_history",
  title: "Card history",
  description:
    "List a card's revisions newest first (label v1, v2, ..., commit sha, author, message, time). Use a sha with revert_card.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: CardIdArg,
    limit: CardHistoryQuery.fields.limit.annotate({ description: "Maximum revisions to return.", default: 20 }),
  }),
  run: async (a, h) => {
    const { id, ...query } = a;
    const revisions = requireFound(await h.cardHistory(id, query), cardNotFound(id));
    return jsonResult({ id, revisions });
  },
});

export const revertCardTool = defineBoardTool({
  name: "revert_card",
  title: "Revert card",
  description:
    "Restore a card to the content of an earlier revision as a new commit. Returns the card write view plus userFeedback[].",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    cardId: CardIdArg,
    targetSha: RevertCardRequest.fields.targetSha.annotate({
      description: "Commit sha of the revision to restore, from card_history.",
      examples: ["3f2a9c1"],
    }),
    idempotencyKey: IdempotencyKeyArg,
  }),
  recover: { not_found: "Call card_history first to pick a valid targetSha for this card." },
  run: async (a, h, caller) => jsonResult(await h.revertCard(a, caller)),
});

const rejectInvalidRefs = (refs: ReadonlyArray<string>): void => {
  const invalid = refs.filter((ref) => parseTweetRef(ref) === null);
  if (invalid.length === 0) return;
  throw new ToolError(
    `Not a valid x.com URL or numeric tweet id: ${invalid.map((ref) => JSON.stringify(ref)).join(", ")}. Pass a status URL like "https://x.com/user/status/1880000000000000000" or the numeric id.`,
  );
};

export const ingestXPostsTool = defineBoardTool({
  name: "ingest_x_posts",
  title: "Ingest X posts",
  description:
    "Fetch X posts, X Articles, or threads by URL or id and place each on the board as an x-post card. Returns the created card write views, any skipped refs, and userFeedback[].",
  hints: OPEN_WORLD,
  scope: "ingest",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    refs: IngestXRequest.fields.refs.annotate({
      description: "1-20 x.com / twitter.com status URLs or numeric tweet ids.",
      examples: [["https://x.com/alice/status/1880000000000000000"]],
    }),
    includeThreads: IngestXRequest.fields.includeThreads.annotate({
      description: "Also fetch the author's self-reply thread for each post.",
      default: false,
    }),
    idempotencyKey: IdempotencyKeyArg,
  }),
  run: async (a, h, caller) => {
    rejectInvalidRefs(a.refs);
    return jsonResult(await h.ingestX(a, caller));
  },
});

export const forkCardTool = defineBoardTool({
  name: "fork_card",
  title: "Fork card",
  description:
    "Create a variant linked as a child of the source card. Inherits content, HTML kits and render hints unless overridden. Omit frame to place it beside the source.",
  hints: LOCAL_UPDATE,
  scope: "write",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    sourceId: CardIdArg.annotate({ description: "Card to fork, from board_snapshot." }),
    id: ForkCardRequest.fields.id.annotate({
      description: "Id for the new card. Omit to derive one from the source id and idempotencyKey.",
    }),
    title: ForkCardRequest.fields.title.annotate({
      description: "Title for the variant; defaults to '<source> variant'.",
    }),
    content: ForkCardRequest.fields.content.annotate({
      description: "Replacement body for the variant. Omit to copy the source content.",
    }),
    frame: ForkCardRequest.fields.frame.annotate({
      description:
        "Position and size; omit to keep the source's size and fan out in a column 120px right of the source, below earlier variants.",
    }),
    commitMessage: ForkCardRequest.fields.commitMessage.annotate({ description: "Revision message." }),
    idempotencyKey: IdempotencyKeyArg,
    kits: ForkCardRequest.fields.kits.annotate({
      description: "Override opt-in Sideshow HTML kits ('issues', 'slides'); omit to inherit from the source card.",
    }),
    meta: ForkCardRequest.fields.meta.annotate({
      description: "Override render hints (code, terminal, diff); omit to inherit from the source card.",
    }),
  }),
  recover: { conflict: "A card with that id already exists. Pick another id or omit id." },
  run: async (a, h, caller) => jsonResult(await h.forkCard(a, caller)),
});

export const createInstancesTool = defineBoardTool({
  name: "create_instances",
  title: "Create instances",
  description:
    "Place up to 50 live instances of a component card as a grid, for a variant matrix. A component is an html card with draugh-props controls. Each instance stores only its own values, so editing the source updates them all. Returns each card's write view plus userFeedback[].",
  hints: LOCAL_UPDATE,
  scope: "write",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    sourceId: CardIdArg.annotate({ description: "The main component card, never one of its instances." }),
    instances: CreateInstancesRequest.fields.instances.annotate({
      description:
        "One entry per cell, row by row. values maps control keys to overrides; omitted keys follow the source. title defaults to the values and the source title.",
      examples: [[{ values: { size: "sm" } }, { values: { size: "lg" } }]],
    }),
    columns: CreateInstancesRequest.fields.columns.annotate({
      description: "Cells per row. Match it to one axis of the matrix; defaults to a near-square grid.",
    }),
    frame: CreateInstancesRequest.fields.frame.annotate({
      description: "First cell's position and size. Omit to place the grid right of the source at the source's size.",
    }),
    idempotencyKey: IdempotencyKeyArg,
  }),
  recover: { bad_request: "Read the source card for its control keys, ranges and options, then retry." },
  run: async (a, h, caller) => jsonResult(await h.createInstances(a, caller)),
});

export const deleteCardTool = defineBoardTool({
  name: "delete_card",
  title: "Delete card",
  description:
    "Human only. Delete the card and all its lineage edges from the selected board. Agent tokens cannot delete cards.",
  hints: DESTRUCTIVE,
  scope: "write",
  input: Schema.Struct({ boardId: OptionalBoardId, id: CardIdArg }),
  recover: HUMAN_ONLY,
  run: async ({ id }, h, caller) => jsonResult(await h.deleteCard(id, caller)),
});
