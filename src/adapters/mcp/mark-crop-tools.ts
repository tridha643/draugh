import { Schema } from "effect";
import { FocusBounds, type Caller, type DeskApiHandlers } from "../../domain/api.ts";
import { MarkId } from "../../domain/board-ids.ts";
import { changedSince, formatMarkItem } from "../../domain/channel-notice.ts";
import { markDigest } from "../../domain/events.ts";
import type { BoardListView } from "../../domain/views.ts";
import type { MarkSummaryView } from "../../domain/mark-views.ts";
import { isDeskError } from "../../ports/errors.ts";
import {
  ToolError,
  type MarkCropResult,
  type ToolImage,
  requireFound,
  markNotFound,
  type ContentBlock,
  type ToolOutput,
  jsonResult,
  type MarkCropsResult,
} from "./tool-output.ts";
import { describeDeskError, defineBoardTool, READ_ONLY } from "./tool-definition.ts";
import { OptionalBoardId, MarkIdArg } from "./tool-schemas.ts";

const MARK_SCAN_PAGE = 50;
const MARK_SCAN_MAX_PAGES = 20;

const findMarks = async (h: DeskApiHandlers, ids: ReadonlyArray<MarkId>, caller: Caller) => {
  const found = new Map<MarkId, MarkSummaryView>();
  let since = 0;
  for (let page = 0; page < MARK_SCAN_MAX_PAGES; page += 1) {
    const { items, nextSeq } = await h.listMarks({ status: "all", since, limit: MARK_SCAN_PAGE }, caller);
    for (const mark of items) found.set(mark.id, mark);
    if (ids.every((id) => found.has(id)) || items.length !== MARK_SCAN_PAGE) break;
    since = nextSeq;
  }
  return found;
};

const MAX_CROPS = 6;

interface FailedCrop {
  readonly id: MarkId;
  readonly error: ToolError;
}

interface RenderedCrop {
  readonly id: MarkId;
  readonly result: MarkCropResult;
  readonly image: ToolImage;
  readonly card: BoardListView["cards"][number] | undefined;
}

type Crop = RenderedCrop | FailedCrop;

const tryCrop = async (
  h: DeskApiHandlers,
  id: MarkId,
): Promise<{ readonly id: MarkId; readonly png: Uint8Array } | FailedCrop> => {
  try {
    return { id, png: requireFound(await h.getMarkCropPng(id), markNotFound(id)) };
  } catch (err) {
    if (err instanceof ToolError) return { id, error: err };
    if (isDeskError(err)) return { id, error: new ToolError(describeDeskError(err, {})) };
    throw err;
  }
};

const cropMarks = async (h: DeskApiHandlers, ids: ReadonlyArray<MarkId>, caller: Caller) => {
  const tries = await Promise.all(ids.map((id) => tryCrop(h, id)));
  const marks = await findMarks(h, ids, caller);
  const { cards } = await h.snapshot({}, caller);
  return tries.map((tried): Crop => {
    if ("error" in tried) return tried;
    const { id, png } = tried;
    const mark = marks.get(id) ?? null;
    const card = cards.find((item) => item.id === mark?.target.cardId);
    const result: MarkCropResult = {
      id,
      mimeType: "image/png",
      bytes: png.byteLength,
      cropUrl: `/v1/marks/${id}/crop.png`,
      mark,
      currentCardRev: card?.rev ?? null,
    };
    const image: ToolImage = { data: Buffer.from(png).toString("base64"), mimeType: "image/png" };
    return { id, result, image, card };
  });
};

const isRendered = (crop: Crop): crop is RenderedCrop => "result" in crop;

const cropLine = ({ id, result: { mark }, card }: RenderedCrop): string => {
  if (mark === null) return `- ${id}: details are past the scan limit; use the submitted review.`;
  const { cardId } = mark.target;
  const line = formatMarkItem({
    id,
    cardId,
    cardTitle: card?.title ?? null,
    cardRev: card?.rev,
    mark: markDigest(mark),
  });
  return changedSince(mark.cardRev, card?.rev)
    ? `${line} The crop shows the current card, so the ink may not line up.`
    : line;
};

const cropBlocks = (crop: Crop): ReadonlyArray<ContentBlock> =>
  isRendered(crop)
    ? [
        { type: "text", text: cropLine(crop) },
        { type: "image", ...crop.image },
      ]
    : [{ type: "text", text: `- ${crop.id}: no crop. ${crop.error.message}` }];

const cropOne = async (h: DeskApiHandlers, id: MarkId, caller: Caller): Promise<ToolOutput> => {
  const [crop] = await cropMarks(h, [id], caller);
  if (crop === undefined || !isRendered(crop)) throw crop?.error ?? new ToolError(markNotFound(id));
  return { ...jsonResult(crop.result), image: crop.image };
};

const cropBatch = async (h: DeskApiHandlers, ids: ReadonlyArray<MarkId>, caller: Caller): Promise<ToolOutput> => {
  const crops = await cropMarks(h, [...new Set(ids)], caller);
  const errors = crops.flatMap((crop) => (isRendered(crop) ? [] : [crop.error]));
  if (errors.length === crops.length) throw new ToolError(errors.map((err) => err.message).join("\n"));
  const structured: MarkCropsResult = {
    crops: crops.map((crop) => (isRendered(crop) ? crop.result : { id: crop.id, error: crop.error.message })),
  };
  return { ...jsonResult(structured), blocks: crops.flatMap(cropBlocks) };
};

export const getMarkCropTool = defineBoardTool({
  name: "get_mark_crop",
  title: "Get mark crop",
  description:
    "Inspect marks as PNGs with the current target and strokes. Pass ids to fetch a whole review in one call before editing any card: each note is followed by its crop, and a note says when its card changed since the mark was drawn. Pass id for one mark. The metadata may be null for marks beyond the scan limit. Use the submitted review for the original text.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: Schema.optionalKey(MarkIdArg),
    ids: Schema.optionalKey(
      Schema.Array(MarkIdArg)
        .annotate({ description: `Up to ${MAX_CROPS} mark ids from one board, instead of id.` })
        .pipe(Schema.check(Schema.isLengthBetween(1, MAX_CROPS))),
    ),
  }),
  run: async ({ id, ids }, h, caller) => {
    if (id !== undefined && ids === undefined) return cropOne(h, id, caller);
    if (ids !== undefined && id === undefined) return cropBatch(h, ids, caller);
    throw new ToolError("Pass either id or ids to get_mark_crop.");
  },
});

export const getCanvasShotTool = defineBoardTool({
  name: "get_canvas_shot",
  title: "Get canvas shot",
  description:
    "Inspect a world-space rectangle as a PNG of shapes, frames and labeled card outlines. Card bodies are omitted. Returns pixel dimensions and a mapping from the top left to world coordinates.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({ boardId: OptionalBoardId, bounds: FocusBounds }),
  run: async ({ bounds }, h, caller) => {
    const { png, ...size } = await h.getCanvasShot(bounds, caller);
    const structured = {
      bounds,
      ...size,
      pixelToWorld: "x = bounds.x + px / pixelsPerUnit, y = bounds.y + py / pixelsPerUnit",
    };
    return { ...jsonResult(structured), image: { data: Buffer.from(png).toString("base64"), mimeType: "image/png" } };
  },
});
