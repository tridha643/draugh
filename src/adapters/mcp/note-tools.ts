import { Schema } from "effect";
import {
  CalloutFields,
  CreateMarkRequest,
  HighlightFields,
  ReadAnnotationsQuery,
  UpdateMarkRequest,
} from "../../domain/api.ts";
import { MarkTargetRef } from "../../domain/mark-record.ts";
import { SectionAnchor } from "../../domain/canvas-shapes.ts";
import { ToolError, jsonResult, requireFound, markNotFound } from "./tool-output.ts";
import { defineBoardTool, LOCAL_CREATE, LOCAL_UPDATE, READ_ONLY } from "./tool-definition.ts";
import { OptionalBoardId, MarkIdArg } from "./tool-schemas.ts";

const NOTE_RECOVERY = {
  forbidden: "Agents edit and resolve only their own notes. Reply to a human mark with ack_mark instead.",
  not_found: "Call read_annotations or list_marks to find valid ids.",
};

const NoteText = CreateMarkRequest.fields.text.pipe(Schema.check(Schema.isMinLength(1)));

const NoteSection = Schema.Struct({
  selector: SectionAnchor.fields.selector,
  textSnippet: SectionAnchor.fields.textSnippet,
});

type NoteSection = typeof NoteSection.Type;

const sectionElement = (section: NoteSection) => ({
  selector: section.selector,
  tag: "",
  textSnippet: section.textSnippet ?? "",
  outerHtmlSnippet: "",
});

const noteTarget = (pin: MarkTargetRef | undefined, section: NoteSection | undefined) => {
  if (section !== undefined && pin?.kind !== "card") {
    throw new ToolError("section needs pin {kind: 'card', id} naming the card that holds the element.");
  }
  if (pin === undefined) return {};
  return { target: { ref: pin, ...(section === undefined ? {} : { element: sectionElement(section) }) } };
};

export const createNoteTool = defineBoardTool({
  name: "create_note",
  title: "Create note",
  description:
    "Leave an agent sticky note. Supply pin for a card, shape, frame, edge or primitive, or at for a free position. A card pin can target a DOM section. Agent notes are excluded from userFeedback[].",
  hints: LOCAL_CREATE,
  scope: "write",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    text: NoteText.annotate({ description: "Note text the human reads." }),
    pin: Schema.optionalKey(
      MarkTargetRef.annotate({
        description:
          "Object to pin to: {kind: card | shape | frame | edge | primitive, id}; an edge id is '<from>-><to>'.",
      }),
    ),
    section: Schema.optionalKey(
      NoteSection.annotate({
        description:
          "With a card pin: the DOM element the note is about, by CSS selector (and textSnippet to find it if the markup shifts).",
      }),
    ),
    at: CreateMarkRequest.fields.anchor.annotate({
      description: "World position of the note's top-left. Required without pin; with pin it overrides auto placement.",
    }),
    tone: CreateMarkRequest.fields.tone.annotate({ description: "Paper tone.", default: "default" }),
  }),
  recover: NOTE_RECOVERY,
  run: async ({ text, tone, pin, section, at }, h, caller) => {
    const req = {
      text,
      ...(tone === undefined ? {} : { tone }),
      ...(at === undefined ? {} : { anchor: at }),
      ...noteTarget(pin, section),
    };
    return jsonResult(await h.createMark(req, caller));
  },
});

export const updateNoteTool = defineBoardTool({
  name: "update_note",
  title: "Update note",
  description:
    "Edit the text, tone or position of a sticky note created by your agent identity. Omitted fields stay unchanged.",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: MarkIdArg,
    text: Schema.optionalKey(NoteText.annotate({ description: "Replacement text." })),
    tone: UpdateMarkRequest.fields.tone.annotate({ description: "Paper tone." }),
    at: UpdateMarkRequest.fields.anchor.annotate({ description: "New world position of the note's top-left." }),
  }),
  recover: NOTE_RECOVERY,
  run: async ({ id, at, ...rest }, h, caller) => {
    const req = { ...rest, ...(at === undefined ? {} : { anchor: at }) };
    return jsonResult(requireFound(await h.updateMark(id, req, caller), markNotFound(id)));
  },
});

export const resolveNoteTool = defineBoardTool({
  name: "resolve_note",
  title: "Resolve note",
  description:
    "Close one of your own agent sticky notes. For a human mark, call ack_mark with status='addressed' and let the human resolve it.",
  hints: LOCAL_UPDATE,
  scope: "edit",
  input: Schema.Struct({ boardId: OptionalBoardId, id: MarkIdArg }),
  recover: NOTE_RECOVERY,
  run: async ({ id }, h, caller) => jsonResult(requireFound(await h.resolveMark(id, caller), markNotFound(id))),
});

const AnnotationIdArg = CalloutFields.id.annotate({
  description: "Annotation id; reuse it to re-lay the same parts. Omit for a new an-<n>.",
});

const TargetArg = CalloutFields.target.annotate({
  description:
    "{kind: card | shape | frame, id} for a board object, or {kind: 'section', cardId, selector, textSnippet?} for a DOM element inside a card, sized to the element's live rect by the browser.",
});

export const addCalloutTool = defineBoardTool({
  name: "add_callout",
  title: "Add callout",
  description:
    "Point at a card, shape, frame, or DOM section with a cobalt label and a sketchy arrow bound from the label to the target. The server places the label on the chosen side (or the first clear side) without overlapping cards, shapes, or notes, and the arrow stays glued as things move. Returns the canvas plus the annotation's part ids.",
  hints: LOCAL_CREATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: AnnotationIdArg,
    target: TargetArg,
    text: CalloutFields.text.annotate({ description: "Label text, 1-500 chars; keep it to a short phrase." }),
    side: CalloutFields.side.annotate({ description: "Side of the target for the label; omit to pick a clear one." }),
    style: CalloutFields.style.annotate({ description: "Plain label or a boxed label.", default: "label" }),
  }),
  recover: { not_found: "Call read_annotations or board_snapshot to find valid ids." },
  run: async (a, h, caller) => jsonResult(await h.annotate({ kind: "callout", ...a }, caller)),
});

export const addHighlightTool = defineBoardTool({
  name: "add_highlight",
  title: "Add highlight",
  description:
    "Draw a padded cobalt box or ellipse (with an optional title) or a titled grouping frame around cards, shapes, and frames, sized from their current bounds. A single DOM section takes no title. Use add_callout alone for a caption and outline. Returns the canvas plus the annotation's part ids.",
  hints: LOCAL_CREATE,
  scope: "edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: AnnotationIdArg,
    targets: HighlightFields.targets.annotate({
      description: "1-50 targets to enclose; a section target stands alone.",
    }),
    shape: HighlightFields.shape.annotate({ description: "Outline to draw.", default: "rect" }),
    padding: HighlightFields.padding.annotate({ description: "World units between targets and outline.", default: 16 }),
    title: HighlightFields.title.annotate({ description: "Frame name, or a label above a box or ellipse." }),
  }),
  recover: { not_found: "Call read_annotations or board_snapshot to find valid ids." },
  run: async (a, h, caller) => jsonResult(await h.annotate({ kind: "highlight", ...a }, caller)),
});

export const readAnnotationsTool = defineBoardTool({
  name: "read_annotations",
  title: "Read annotations",
  description:
    "Read current marks, sticky notes, captured element details, edges, shapes, frames and agent primitives. Filter by cardId for the surrounding annotations. Use includeResolved=true for closed marks.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    ids: ReadAnnotationsQuery.fields.ids.annotate({ description: "Only these shape and frame ids." }),
    bounds: ReadAnnotationsQuery.fields.bounds.annotate({
      description: "Filter shapes and frames by intersecting unrotated world bounds {x,y,w,h}.",
    }),
    limit: ReadAnnotationsQuery.fields.limit.annotate({
      description: "Cap shapes. moreShapes counts omitted matches. Marks, edges and primitives are unaffected.",
    }),
    cardId: ReadAnnotationsQuery.fields.cardId.annotate({
      description: "Only marks on this card, edges touching it, shapes on or bound to it, and frames around it.",
    }),
    includeResolved: ReadAnnotationsQuery.fields.includeResolved.annotate({
      description: "Also return resolved marks.",
      default: false,
    }),
  }),
  run: async (a, h, caller) => jsonResult(await h.readAnnotations(a, caller)),
});
