import { Option, Schema } from "effect";
import type { CardKind, Frame, HeightMode } from "./board.ts";
import { parseTraceContent } from "./trace.ts";

/**
 * Per-kind card size envelope. `w` is the default width; `mode` is the height mode a card gets when its writer
 * omits `frame.h`; `auto` cards keep their height inside `[minH, maxH]`.
 */
interface SizePolicy {
  readonly w: number;
  readonly seedH: number;
  readonly minH: number;
  readonly maxH: number;
  readonly mode: HeightMode;
}

export const CARD_SIZE_POLICY = {
  md: { w: 560, seedH: 320, minH: 140, maxH: 880, mode: "auto" },
  diff: { w: 680, seedH: 320, minH: 140, maxH: 760, mode: "auto" },
  html: { w: 640, seedH: 400, minH: 160, maxH: 1400, mode: "auto" },
  "x-post": { w: 440, seedH: 300, minH: 180, maxH: 680, mode: "fixed" },
  image: { w: 560, seedH: 420, minH: 48, maxH: 560, mode: "fixed" },
  trace: { w: 520, seedH: 320, minH: 120, maxH: 720, mode: "auto" },
  shader: { w: 520, seedH: 360, minH: 360, maxH: 360, mode: "fixed" },
  code: { w: 640, seedH: 240, minH: 96, maxH: 900, mode: "auto" },
  terminal: { w: 680, seedH: 240, minH: 96, maxH: 760, mode: "auto" },
  json: { w: 560, seedH: 320, minH: 96, maxH: 880, mode: "auto" },
} as const satisfies Record<CardKind, SizePolicy>;

/** Auto-fit ignores height changes smaller than this, so 1-2px font reflows never ping-pong between tabs. */
export const AUTOFIT_HYSTERESIS_PX = 4;

/** Heights snap up to Draugh's 4px rhythm. */
export const snapHeight = (h: number): number => Math.ceil(h / 4) * 4;

/** A measured content height as an auto card height: snapped to 4px, then held inside the kind's envelope. */
export const clampAutoHeight = (kind: CardKind, h: number): number => {
  const { minH, maxH } = CARD_SIZE_POLICY[kind];
  return Math.min(maxH, Math.max(minH, snapHeight(h)));
};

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
