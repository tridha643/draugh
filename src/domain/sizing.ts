import { Option, Schema } from "effect";
import type { Frame } from "./board.ts";
import type { CardKind, HeightMode } from "./board-values.ts";
import { CARD_SIZE_POLICY, clampAutoHeight } from "./card-sizing.ts";
import { parseTraceContent } from "./trace.ts";

/** `.desk-md` prose: 15px / 1.65 lines, 64px of padding, roughly 8.2px per character. */
const MD_LINE_PX = 25;
const MD_PADDING_PX = 64;
const MD_CHAR_PX = 8.2;
const MERMAID_BLOCK_PX = 340;
const TABLE_ROW_EXTRA_PX = 20;
const MERMAID_FENCE_RE = /^```mermaid/gm;
const TABLE_ROW_RE = /^\|.+\|$/gm;

const estimateMarkdown = (content: string, w: number): number => {
  const charsPerLine = Math.max(24, Math.floor((w - MD_PADDING_PX) / MD_CHAR_PX));
  const lines = content.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
  const mermaid = content.match(MERMAID_FENCE_RE)?.length ?? 0;
  const tableRows = content.match(TABLE_ROW_RE)?.length ?? 0;
  return lines * MD_LINE_PX + mermaid * MERMAID_BLOCK_PX + tableRows * TABLE_ROW_EXTRA_PX + MD_PADDING_PX;
};

/** `@pierre/diffs` rows are 21px; each file adds a 40px header; the section pads 32px. */
const estimateDiff = (content: string): number => {
  const lines = content.split("\n");
  const files = lines.filter((line) => line.startsWith("+++ ")).length;
  return lines.length * 21 + files * 40 + 32;
};

/** Code rows are 20px under a 36px header, padded 24px; terminal rows are 19px under a 32px title bar. */
const estimateCode = (content: string): number => content.split("\n").length * 20 + 60;
const estimateTerminal = (content: string): number => content.split("\n").length * 19 + 56;
/** Trace cards: 64px of header and padding around one 36px row per inline step. */
const estimateTrace = (content: string): number => parseTraceContent(content).steps.length * 36 + 64;

const ESTIMATORS: ReadonlyMap<CardKind, (content: string, w: number) => number> = new Map<
  CardKind,
  (content: string, w: number) => number
>([
  ["md", estimateMarkdown],
  ["diff", estimateDiff],
  ["code", estimateCode],
  ["terminal", estimateTerminal],
  ["trace", estimateTrace],
]);

/**
 * Deterministic seed height for a card no browser has measured yet, so the first paint and headless PNGs
 * start near the true height. Markdown, diffs, code, terminal, and traces estimate from content; other
 * kinds use the seed.
 */
export const estimateInitialHeight = (kind: CardKind, content: string, w: number): number => {
  const estimate = ESTIMATORS.get(kind);
  return estimate === undefined ? CARD_SIZE_POLICY[kind].seedH : clampAutoHeight(kind, estimate(content, w));
};

interface Size {
  readonly w: number;
  readonly h: number;
}

const Extent = Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0)));
/** Image card JSON content as far as sizing cares: the asset's intrinsic pixel size. */
const decodeNaturalSize = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ naturalWidth: Extent, naturalHeight: Extent })),
);

/** Image card caption shown under the picture; it adds one caption row to the card height. */
const decodeCaption = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ caption: Schema.NonEmptyString })),
);
const CAPTION_PX = 32;

const captionHeight = (content: string): number => (Option.isSome(decodeCaption(content)) ? CAPTION_PX : 0);

const naturalSize = (content: string): Size | null =>
  Option.match(decodeNaturalSize(content), {
    onNone: () => null,
    onSome: ({ naturalWidth, naturalHeight }) => ({ w: naturalWidth, h: naturalHeight }),
  });

/** Image cards keep the asset's aspect ratio with the longer side at most 560px (and never below 64x48). */
const pictureSize = (content: string): Size => {
  const natural = naturalSize(content);
  if (natural === null) return { w: CARD_SIZE_POLICY.image.w, h: CARD_SIZE_POLICY.image.seedH };
  const scale = Math.min(1, CARD_SIZE_POLICY.image.maxH / natural.w, CARD_SIZE_POLICY.image.maxH / natural.h);
  return { w: Math.max(64, Math.round(natural.w * scale)), h: Math.max(48, Math.round(natural.h * scale)) };
};

/** The picture plus a caption row when the image card carries a `caption`. */
const imageSize = (content: string): Size => {
  const picture = pictureSize(content);
  return { w: picture.w, h: picture.h + captionHeight(content) };
};

/** A frame as a writer may send it: only the position is required. */
interface FrameInput {
  readonly x: number;
  readonly y: number;
  readonly w?: number;
  readonly h?: number;
  readonly zIndex?: number;
  readonly heightMode?: HeightMode;
}

/** Markdown and diffs auto-fit even at an explicit height; any other explicit height is meant as fixed. */
const explicitHeightMode = (kind: CardKind): HeightMode => (kind === "md" || kind === "diff" ? "auto" : "fixed");

const seedSize = (kind: CardKind, content: string, w: number | undefined): Size => {
  if (kind === "image") {
    const image = imageSize(content);
    return { w: w ?? image.w, h: image.h };
  }
  const width = w ?? CARD_SIZE_POLICY[kind].w;
  return { w: width, h: estimateInitialHeight(kind, content, width) };
};

const heightModeOf = (kind: CardKind, input: FrameInput): HeightMode =>
  input.heightMode ?? (input.h === undefined ? CARD_SIZE_POLICY[kind].mode : explicitHeightMode(kind));

/**
 * Full frame for a card write: kind-aware default width, a seed height when `h` is omitted, and the height
 * mode. An omitted `input` places a new card at the origin.
 */
export const resolveFrame = (kind: CardKind, content: string, input: FrameInput | undefined): Frame => {
  const base = input ?? { x: 0, y: 0 };
  const seed = seedSize(kind, content, base.w);
  return {
    x: base.x,
    y: base.y,
    w: seed.w,
    h: base.h ?? seed.h,
    zIndex: base.zIndex ?? 0,
    heightMode: heightModeOf(kind, base),
  };
};
