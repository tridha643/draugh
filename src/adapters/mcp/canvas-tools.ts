import { Schema } from "effect";
import {
  CanvasDrawRequest,
  ConnectCardsRequest,
  ExplainWithPenRequest,
  FocusViewportRequest,
  MutateCanvasRequest,
  SetPaletteRequest,
} from "../../domain/api.ts";
import { GEO_KINDS, STROKE_STYLES } from "../../domain/geo.ts";
import { TEXT_FONT_FAMILIES } from "../../domain/text-fonts.ts";
import { defineBoardTool, LOCAL_UPDATE, LOCAL_CREATE, READ_ONLY, HUMAN_ONLY } from "./tool-definition.ts";
import { OptionalBoardId, CardIdArg } from "./tool-schemas.ts";
import { jsonResult } from "./tool-output.ts";

export const connectCardsTool = defineBoardTool({
  name: "connect_cards",
  title: "Connect cards",
  description:
    "Draw (connect) or remove (disconnect) a tree lineage edge from parent card to child card. Lineage edges must form a forest (at most one parent per card, no cycles or backlinks; violations return 400). Connecting an existing edge restyles it with any style, routing, color, or bend you pass. Returns every edge after the change plus userFeedback[].",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    from: CardIdArg.annotate({ description: "Card the edge starts at." }),
    to: CardIdArg.annotate({ description: "Card the edge points to." }),
    action: ConnectCardsRequest.fields.action.annotate({ description: "Add or remove the edge.", default: "connect" }),
    style: ConnectCardsRequest.fields.style.annotate({
      description:
        "smooth for a clean line, sketchy for hand-drawn, dashed for spaced dashes, dotted for dots, flow for moving dashes toward the destination, none to hide the shaft.",
      default: "smooth",
    }),
    routing: ConnectCardsRequest.fields.routing.annotate({
      description: "Curved, straight, or elbow (orthogonal) path.",
      default: "curved",
    }),
    color: ConnectCardsRequest.fields.color.annotate({
      description: "Hex color like #2f3cff; omit for the board default.",
    }),
    bend: ConnectCardsRequest.fields.bend.annotate({
      description:
        "{dx, dy} offsets the curve's midpoint from the straight midpoint of its two card anchors (an elbow slides its middle segment); null clears the bend back to the auto shape; omit to keep any bend.",
    }),
  }),
  run: async (a, h, caller) => jsonResult(await h.connectCards(a, caller)),
});

export const canvasDrawTool = defineBoardTool({
  name: "canvas_draw",
  title: "Draw on canvas",
  description:
    "Place agent frames, shapes, arrows, and labels on the board in world units, drawn in cobalt so the human can tell them from their own red pen. action 'add' upserts primitives by id; 'clear' removes the given ids, or every agent primitive when ids is omitted. Returns all primitives plus userFeedback[].",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    action: CanvasDrawRequest.fields.action.annotate({ description: "Add or clear primitives.", default: "add" }),
    primitives: CanvasDrawRequest.fields.primitives.annotate({
      description: `Up to 200 primitives to add; reusing an id replaces that primitive. Boxes (frame, rect, diamond, ellipse, text, ${GEO_KINDS.join(", ")}) span x, y, w, h; line and arrow run from (x, y) to (x + w, y + h). strokeStyle (${STROKE_STYLES.join(" | ")}) styles outlines and connectors. Use flow for moving dashes on lines and arrows. Set arrowheadStart/End independently and use waypoints for multipoint lines. text labels primitives; text primitives take fontFamily (${TEXT_FONT_FAMILIES.join(" | ")}, default excalidraw hand-drawn Excalifont). color defaults to agent cobalt #2f3cff; the human's crimson is reserved.`,
    }),
    ids: CanvasDrawRequest.fields.ids.annotate({ description: "With action 'clear', only remove these ids." }),
  }),
  run: async (a, h, caller) => jsonResult(await h.drawCanvas(a, caller)),
});

export const mutateCanvasTool = defineBoardTool({
  name: "mutate_canvas",
  title: "Mutate canvas",
  description:
    "Edit canvas shapes, arrows, text and frames in one commit. Frames apply first. Bind arrow endpoints to card, shape or frame ports. Use read_annotations for existing IDs. Returns ink, frames and userFeedback[].",
  hints: LOCAL_CREATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    changesOnly: MutateCanvasRequest.fields.changesOnly.annotate({
      description:
        "Prefer true on large boards. Return only changed ink and frames, deletedShapeIds, deletedFrameIds, seq, userFeedback and any warnings.",
    }),
    upsertShapes: MutateCanvasRequest.fields.upsertShapes.annotate({
      description: `Shapes to create or replace by id (omit id for a new sh-<n>). rect, diamond, ellipse, line, arrow and tldraw-style kinds (${GEO_KINDS.join(", ")}) span (x1, y1) to (x2, y2) and take an optional label; text sits at (x, y) baseline with size and optional fontFamily (${TEXT_FONT_FAMILIES.join(" | ")}, default excalidraw hand-drawn Excalifont); stroke is [x, y, pressure] points with size and optional highlighter. Use groupId to move together, parentId for frame containment, locked to prevent edits. Text and labels support richText runs, align, labelColor and autoSize. Outlines and connectors take strokeStyle (${STROKE_STYLES.join(" | ")}). Use flow for moving dashes on lines and arrows. Use fillStyle on closed shapes. Set arrowheadStart and arrowheadEnd independently. Use actual port coordinates for bound endpoints to keep bends in place. Lines and arrows take interior waypoints [{x,y}], spline (line | cubic), routing (straight | curved | elbow), curve {x, y} control point, and startBinding/endBinding {targetKind: card | shape | frame, targetId, anchor: n | ne | e | se | s | sw | w | nw}.`,
    }),
    patchShapes: MutateCanvasRequest.fields.patchShapes.annotate({
      description:
        "Partial updates by existing id: dx/dy translate, other fields overwrite, null clears curve or detaches startBinding/endBinding. Moving an endpoint detaches it unless the same patch re-binds it.",
    }),
    deleteShapeIds: MutateCanvasRequest.fields.deleteShapeIds.annotate({
      description: "Shape ids to remove; arrows bound to them come loose.",
    }),
    upsertFrames: MutateCanvasRequest.fields.upsertFrames.annotate({
      description:
        "Named layer/grouping frames {id?, name, x, y, w, h} to create or replace (omit id for a new fr-<n>). Numbered Excalidraw frames (e.g. '01 · Flow') act as keyboard-navigable layers the human steps through with arrow keys.",
    }),
    patchFrames: MutateCanvasRequest.fields.patchFrames.annotate({
      description: "Frame updates by id: name, x, y, w, h overwrite; dx/dy translate. Bound arrows follow.",
    }),
    deleteFrameIds: MutateCanvasRequest.fields.deleteFrameIds.annotate({
      description: "Frame ids to remove; arrows bound to them come loose.",
    }),
  }),
  recover: { not_found: "Call read_annotations to list valid shape and frame ids." },
  run: async (a, h, caller) => jsonResult(await h.mutateCanvas(a, caller)),
});

export const focusViewportTool = defineBoardTool({
  name: "focus_viewport",
  title: "Focus viewport",
  description:
    "Ask the browser viewing this board to frame a cardId or world-space bounds. The camera hint is temporary and may be ignored during interaction or Deep Dive.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    cardId: FocusViewportRequest.fields.cardId.annotate({ description: "Card to frame." }),
    bounds: FocusViewportRequest.fields.bounds.annotate({ description: "World-space region to frame instead." }),
  }),
  run: async (a, h, caller) => jsonResult(await h.focusViewport(a, caller)),
});

export const explainWithPenTool = defineBoardTool({
  name: "explain_with_pen",
  title: "Explain with a pen",
  description:
    "Explain cards to someone watching the board. Each step writes a short note by hand under its card, with an arrow to it, and can circle one element. Steps play one after another and the camera follows. Nothing is saved: each note fades after a few seconds, and nobody sees it unless the board is open. Use add_callout for a label that stays.",
  hints: LOCAL_CREATE,
  scope: "write",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    steps: ExplainWithPenRequest.fields.steps.annotate({
      description:
        "1-6 notes in reading order: {cardId, text, selector?}. text is one plain phrase, up to 90 characters. selector is a CSS selector for the element to circle inside the card; without a match the note still appears.",
    }),
  }),
  run: async (a, h, caller) => jsonResult(await h.explainWithPen(a, caller)),
});

export const setPaletteTool = defineBoardTool({
  name: "set_palette",
  title: "Set palette",
  description: "Human only. Change the surface palette across the workspace. Returns the palette and board sequence.",
  hints: LOCAL_UPDATE,
  scope: "write",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    palette: SetPaletteRequest.fields.palette.annotate({ description: "Palette to switch to." }),
  }),
  recover: HUMAN_ONLY,
  run: async (a, h, caller) => jsonResult(await h.setPalette(a, caller)),
});
