import type {
  AgentPrimitive,
  ArrowBinding,
  CanvasFrame,
  CanvasMembership,
  Card,
  Edge,
  Frame,
  ImageContent,
  InkPoint,
  InkShape,
  LineRange,
  LineStyle,
  Mark,
  MarkElement,
  MarkNoteData,
  MarkReply,
  MarkTargetRef,
  RichTextRun,
  SectionAnchor,
  TextStyle,
  XAuthor,
  XMedia,
  XPost,
} from "../../types";
import type { Bounds, Point } from "../../../../src/domain/geo";

/** Equal length and pairwise `same`, where two absent lists also match. */
export function sameList<T>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
  same: (left: T, right: T) => boolean,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (!same(left[index]!, right[index]!)) return false;
  }
  return true;
}

const sameValue = (left: string, right: string): boolean => left === right;

const sameBox = (left: Bounds, right: Bounds): boolean =>
  left.x === right.x && left.y === right.y && left.w === right.w && left.h === right.h;

const samePoint = (left: Point, right: Point): boolean => left.x === right.x && left.y === right.y;

export function sameFrame(left: Frame, right: Frame): boolean {
  return left === right || (sameBox(left, right) && left.heightMode === right.heightMode);
}

function sameOptionalPoint(left: Point | undefined, right: Point | undefined): boolean {
  if (left === right) return true;
  return left !== undefined && right !== undefined && samePoint(left, right);
}

function sameBounds(left: Bounds | undefined, right: Bounds | undefined): boolean {
  if (left === right) return true;
  return left !== undefined && right !== undefined && sameBox(left, right);
}

const sameXMedia = (left: XMedia, right: XMedia): boolean =>
  left.type === right.type && left.url === right.url && left.poster === right.poster;

function sameXAuthor(left: XAuthor, right: XAuthor): boolean {
  return left.name === right.name && left.handle === right.handle && left.avatarUrl === right.avatarUrl;
}

function sameXQuote(left: XPost["quote"], right: XPost["quote"]): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.text === right.text && sameXAuthor(left.author, right.author);
}

function sameXArticle(left: XPost["article"], right: XPost["article"]): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.title === right.title && left.excerpt === right.excerpt && left.markdown === right.markdown;
}

function sameXSnapshot(left: XPost["snapshot"], right: XPost["snapshot"]): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.url === right.url && left.width === right.width && left.height === right.height;
}

function sameXText(left: XPost, right: XPost): boolean {
  return (
    left.url === right.url &&
    left.text === right.text &&
    left.createdAt === right.createdAt &&
    left.pending === right.pending
  );
}

export function sameXPost(left: XPost | undefined, right: XPost | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    sameXText(left, right) &&
    sameXAuthor(left.author, right.author) &&
    sameXQuote(left.quote, right.quote) &&
    sameXArticle(left.article, right.article) &&
    sameXSnapshot(left.snapshot, right.snapshot) &&
    sameList(left.mediaUrls, right.mediaUrls, sameValue) &&
    sameList(left.media, right.media, sameXMedia)
  );
}

export function sameImage(left: ImageContent | undefined, right: ImageContent | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.url === right.url &&
    left.alt === right.alt &&
    left.naturalWidth === right.naturalWidth &&
    left.naturalHeight === right.naturalHeight &&
    left.caption === right.caption
  );
}

/** What a card shows, apart from where it sits. */
export function sameCardMeta(left: Card, right: Card): boolean {
  return (
    left.kind === right.kind &&
    left.title === right.title &&
    left.rev === right.rev &&
    left.url === right.url &&
    left.pngUrl === right.pngUrl &&
    left.srcdoc === right.srcdoc &&
    sameXPost(left.x, right.x) &&
    sameImage(left.image, right.image)
  );
}

export function sameCard(left: Card, right: Card): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.order === right.order &&
      sameFrame(left.frame, right.frame) &&
      sameCardMeta(left, right))
  );
}

export function sameEdge(left: Edge, right: Edge): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.from === right.from &&
      left.to === right.to &&
      left.style === right.style &&
      left.routing === right.routing &&
      left.color === right.color &&
      sameOptionalPoint(left.bend, right.bend))
  );
}

function sameTextRun(left: RichTextRun, right: RichTextRun): boolean {
  return (
    left.text === right.text &&
    left.bold === right.bold &&
    left.italic === right.italic &&
    left.underline === right.underline &&
    left.strike === right.strike &&
    left.code === right.code
  );
}

function sameMembership(a: CanvasMembership, b: CanvasMembership) {
  return (
    (a.groupId || undefined) === (b.groupId || undefined) &&
    (a.parentId || undefined) === (b.parentId || undefined) &&
    a.locked === b.locked
  );
}

function sameLineStyle(a: LineStyle, b: LineStyle) {
  return (
    a.arrowheadStart === b.arrowheadStart &&
    a.arrowheadEnd === b.arrowheadEnd &&
    a.spline === b.spline &&
    sameList(a.waypoints, b.waypoints, samePoint)
  );
}

function sameTextStyle(a: TextStyle, b: TextStyle) {
  return (
    a.fontFamily === b.fontFamily &&
    a.align === b.align &&
    a.verticalAlign === b.verticalAlign &&
    a.autoSize === b.autoSize &&
    a.labelColor === b.labelColor &&
    sameList(a.richText, b.richText, sameTextRun)
  );
}

export function sameCanvasFrame(left: CanvasFrame, right: CanvasFrame): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.name === right.name &&
      sameMembership(left, right) &&
      left.clip === right.clip &&
      sameBox(left, right))
  );
}

export function sameNoteData(left: MarkNoteData | undefined, right: MarkNoteData | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.text === right.text &&
    left.dx === right.dx &&
    left.dy === right.dy &&
    left.tone === right.tone &&
    left.w === right.w &&
    left.h === right.h
  );
}

export function sameTargetRef(left: MarkTargetRef | undefined, right: MarkTargetRef | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.kind === right.kind && left.id === right.id;
}

function sameLineRange(left: LineRange | undefined, right: LineRange | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.start === right.start && left.end === right.end;
}

function sameRecord(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index++) {
    const key = leftKeys[index]!;
    if (left[key] !== right[key]) return false;
  }
  return true;
}

function sameElement(left: MarkElement | undefined, right: MarkElement | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.selector === right.selector &&
    left.tag === right.tag &&
    left.textSnippet === right.textSnippet &&
    left.outerHtmlSnippet === right.outerHtmlSnippet &&
    sameBounds(left.rect, right.rect) &&
    sameRecord(left.styles, right.styles)
  );
}

const sameReply = (left: MarkReply, right: MarkReply): boolean =>
  left.instance === right.instance && left.body === right.body && left.status === right.status && left.at === right.at;

function sameMarkState(left: Mark, right: Mark): boolean {
  return (
    left.label === right.label &&
    left.status === right.status &&
    left.submittedAt === right.submittedAt &&
    left.authorKind === right.authorKind &&
    left.author === right.author &&
    sameList(left.replies, right.replies, sameReply)
  );
}

export function sameMark(left: Mark, right: Mark): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.clientKey === right.clientKey &&
      left.cardId === right.cardId &&
      sameMarkState(left, right) &&
      sameTargetRef(left.targetRef, right.targetRef) &&
      sameNoteData(left.note, right.note) &&
      sameLineRange(left.lineRange, right.lineRange) &&
      sameElement(left.element, right.element))
  );
}

function sameBinding(left: ArrowBinding | undefined, right: ArrowBinding | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.targetKind === right.targetKind &&
    left.targetId === right.targetId &&
    left.anchor === right.anchor
  );
}

function sameAnchorPlace(left: SectionAnchor, right: SectionAnchor): boolean {
  return (
    left.offsetX === right.offsetX &&
    left.offsetY === right.offsetY &&
    left.fallbackDocX === right.fallbackDocX &&
    left.fallbackDocY === right.fallbackDocY &&
    left.fitPadding === right.fitPadding
  );
}

function sameSectionAnchor(
  left: SectionAnchor | undefined,
  right: SectionAnchor | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.selector === right.selector &&
    (left.textSnippet || undefined) === (right.textSnippet || undefined) &&
    sameAnchorPlace(left, right)
  );
}

const sameInkPoint = (left: InkPoint, right: InkPoint): boolean =>
  left[0] === right[0] && left[1] === right[1] && left[2] === right[2];

type InkOf<Key extends PropertyKey> = Extract<InkShape, Record<Key, unknown>>;

function sameInkPaint(left: InkShape, right: InkShape): boolean {
  return (
    left.rotation === right.rotation &&
    left.color === right.color &&
    left.strokeWidth === right.strokeWidth &&
    left.opacity === right.opacity
  );
}

/** Every field all ink kinds share. */
function sameInkBase(left: InkShape, right: InkShape): boolean {
  return (
    left.kind === right.kind &&
    left.id === right.id &&
    left.seed === right.seed &&
    sameMembership(left, right) &&
    left.markId === right.markId &&
    left.cardId === right.cardId &&
    sameInkPaint(left, right) &&
    sameSectionAnchor(left.sectionAnchor, right.sectionAnchor)
  );
}

function sameStroke(left: InkOf<"points">, right: InkOf<"points">): boolean {
  return left.highlighter === right.highlighter && left.size === right.size && sameList(left.points, right.points, sameInkPoint);
}

function sameText(left: InkOf<"text">, right: InkOf<"text">): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.text === right.text &&
    left.size === right.size &&
    sameTextStyle(left, right)
  );
}

function sameEndpoints(left: InkOf<"x1">, right: InkOf<"x1">): boolean {
  return (
    left.x1 === right.x1 &&
    left.y1 === right.y1 &&
    left.x2 === right.x2 &&
    left.y2 === right.y2 &&
    sameOptionalPoint(left.curve, right.curve) &&
    sameBinding(left.startBinding, right.startBinding) &&
    sameBinding(left.endBinding, right.endBinding)
  );
}

function sameRoughShape(left: InkOf<"x1">, right: InkOf<"x1">): boolean {
  return (
    sameEndpoints(left, right) &&
    left.label === right.label &&
    sameTextStyle(left, right) &&
    sameLineStyle(left, right) &&
    left.fillStyle === right.fillStyle &&
    left.routing === right.routing &&
    left.strokeStyle === right.strokeStyle
  );
}

export function sameInkShape(left: InkShape, right: InkShape): boolean {
  if (left === right) return true;
  if (!sameInkBase(left, right)) return false;
  if (left.kind === "stroke" && right.kind === "stroke") return sameStroke(left, right);
  if (left.kind === "text" && right.kind === "text") return sameText(left, right);
  return "x1" in left && "x1" in right && sameRoughShape(left, right);
}

export function samePrimitive(left: AgentPrimitive, right: AgentPrimitive): boolean {
  return (
    left === right ||
    (left.id === right.id && left.kind === right.kind && sameBox(left, right) && samePrimitiveLook(left, right))
  );
}

function samePrimitiveLook(left: AgentPrimitive, right: AgentPrimitive): boolean {
  return (
    left.color === right.color &&
    left.text === right.text &&
    left.strokeStyle === right.strokeStyle &&
    left.routing === right.routing &&
    left.fillStyle === right.fillStyle &&
    sameTextStyle(left, right) &&
    sameLineStyle(left, right)
  );
}
