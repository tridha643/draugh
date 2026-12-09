export type Palette = "light" | "peach" | "black" | "night";
export const PALETTES: readonly Palette[] = ["light", "peach", "black", "night"];

export type CardKind = "html" | "md" | "diff" | "shader" | "x-post" | "image" | "code" | "terminal" | "json" | "trace";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** `auto` cards grow and shrink to their content; `fixed` (and an absent mode on older boards) keep their height. */
export type HeightMode = "auto" | "fixed";

export interface Frame extends Bounds {
  readonly heightMode?: HeightMode;
}

export interface XAuthor {
  readonly name: string;
  readonly handle: string;
  readonly avatarUrl?: string;
}

/** The signed-in 2× X.com screenshot saved at ingest (`/a/x-<id>.png`); `width`/`height` are CSS px. */
export interface XSnapshot {
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

export interface XMedia {
  readonly type: "photo" | "video";
  readonly url: string;
  readonly poster?: string;
}

export interface XPost {
  readonly url: string;
  readonly author: XAuthor;
  readonly text: string;
  readonly createdAt?: string;
  readonly quote?: { readonly author: XAuthor; readonly text: string };
  /** `markdown` is the full X Article body when hydrated; `excerpt` is its first lines. */
  readonly article?: { readonly title: string; readonly excerpt: string; readonly markdown?: string };
  readonly mediaUrls: readonly string[];
  /** Typed photos and playable mp4 videos (FxTwitter); absent on older cards. */
  readonly media?: readonly XMedia[];
  readonly snapshot?: XSnapshot;
  /** Optimistic paste placeholder shown while `POST /v1/ingest/x` runs. */
  readonly pending?: boolean;
}

export interface ImageContent {
  readonly url: string;
  readonly alt: string;
  readonly naturalWidth?: number;
  readonly naturalHeight?: number;
  /** Shown under the picture. */
  readonly caption?: string;
}

export interface Card {
  readonly id: string;
  readonly kind: CardKind;
  readonly title: string;
  readonly rev: number;
  readonly frame: Frame;
  /** Integer stack order from the wire's `zIndex`; higher sorts in front. */
  readonly order: number;
  readonly url?: string;
  readonly pngUrl?: string;
  readonly x?: XPost;
  /** Image cards: asset URL + intrinsic size (hydrated from the card's JSON content). */
  readonly image?: ImageContent;
  /** Standalone-dev fallback only: inline document used when the sandbox origin is unreachable. */
  readonly srcdoc?: string;
}

/** `smooth` crisp vector stroke or `sketchy` hand-drawn `roughjs` stroke. */
export type ArrowStyle = "smooth" | "sketchy";

export interface Edge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** Absent means `smooth`. */
  readonly style?: ArrowStyle;
  /** Absent means `curved`. */
  readonly routing?: LineRouting;
  /** Hex color override; absent means the palette's lineage color. */
  readonly color?: string;
  /** Curve midpoint offset from the straight midpoint of the two card anchors; survives either card moving. */
  readonly bend?: Point;
}

export type MarkStatus = "open" | "seen" | "working" | "addressed" | "resolved";

export type MarkTone = "default" | "butter" | "rose" | "mist" | "sage";
export const MARK_TONES: readonly MarkTone[] = ["default", "butter", "rose", "mist", "sage"];

export interface MarkNoteData {
  readonly text: string;
  /** Anchored: offset from the target object's top-right corner. Free-floating: world position. */
  readonly dx: number;
  readonly dy: number;
  /** Sticky-note paper tone; absent means `default`. */
  readonly tone?: MarkTone;
  /** Manual resize in world units (`noteSize` on the wire); absent means `NOTE_W` wide, growing with its text. */
  readonly w?: number;
  readonly h?: number;
}

/** DOM element picked inside a live HTML card with the inspect tool. */
export interface MarkElement {
  readonly selector: string;
  readonly tag: string;
  readonly textSnippet: string;
  readonly outerHtmlSnippet: string;
  /** A few live computed CSS properties (`fontFamily`, `padding`, `color`, ...), so agents see how it renders. */
  readonly styles?: Readonly<Record<string, string>>;
  /** Box in the card document's CSS px when it was picked. */
  readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** Canvas object kinds a sticky note can pin to. */
export type MarkTargetKind = "card" | "shape" | "frame" | "edge" | "primitive";

/** The object a sticky note pins to; an `edge` id is `<from>-><to>`. */
export interface MarkTargetRef {
  readonly kind: MarkTargetKind;
  readonly id: string;
}

/** One non-empty reply in a mark's thread, shown below the note text. */
export interface MarkReply {
  readonly instance: string;
  readonly body: string;
  /** The `seen | working | addressed` ack the reply carried. */
  readonly status?: string;
  readonly at?: string;
}

export interface Mark {
  readonly id: string;
  readonly label: string;
  /** `null` for a free-floating sticky note, or one pinned to a non-card object (`targetRef`). */
  readonly cardId: string | null;
  /** Wire `target.ref`, or `{ kind: "card", id: cardId }` for card notes; absent on free-floating notes. */
  readonly targetRef?: MarkTargetRef;
  readonly status: MarkStatus;
  readonly note?: MarkNoteData;
  /** Stable React key that survives the local → server id swap, so a focused note never remounts. */
  readonly clientKey?: string;
  /** Every non-empty reply, oldest first. */
  readonly replies?: readonly MarkReply[];
  readonly element?: MarkElement;
  /** `agent` for a cobalt agent sticky note; absent means the human's own mark. */
  readonly authorKind?: "agent";
  /** ISO timestamp when this human mark was last explicitly sent to an agent (`POST /v1/feedback/submit`). */
  readonly submittedAt?: string | null;
  /** Instance that wrote an agent note, e.g. `codex@vps-1`. */
  readonly author?: string;
  /** Code or diff review anchor: 1-based inclusive source lines. */
  readonly lineRange?: LineRange;
}

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export type InkPoint = readonly [number, number, number];

/**
 * DOM section inside a card's sandboxed document that an ink shape is anchored to.
 * `offsetX`/`offsetY` place the shape's bounds top-left relative to the element's top-left;
 * `fallbackDocX`/`fallbackDocY` preserve document-space coordinates if the element is removed.
 */
export interface SectionAnchor {
  readonly selector: string;
  readonly textSnippet?: string;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly fallbackDocX: number;
  readonly fallbackDocY: number;
  /** Agent-pinned anchor not measured yet: fit the box to the element's live rect grown by this many units. */
  readonly fitPadding?: number;
}

interface InkBase {
  readonly id: string;
  readonly seed: number;
  readonly markId?: string;
  readonly cardId?: string;
  readonly sectionAnchor?: SectionAnchor;
  /** Radians, clockwise, around the shape's own bounds center. */
  readonly rotation?: number;
  /** CSS color; absent means the layer's red-pen ink. */
  readonly color?: string;
  /** Toolbar stroke weight (2 / 4 / 7); absent means 4. */
  readonly strokeWidth?: number;
  readonly opacity?: number;
}

export type RoughKind = "rect" | "diamond" | "ellipse" | "line" | "arrow";

/** The eight perimeter snap ports of a bindable item, clockwise from the top. */
export const SNAP_ANCHORS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export type SnapAnchor = (typeof SNAP_ANCHORS)[number];

/** What a line or arrow endpoint is glued to: a card, a grouping frame, or a closed ink shape (`rect | diamond | ellipse`). */
export type BindTargetKind = "card" | "shape" | "frame";
export const BIND_TARGET_KINDS: readonly BindTargetKind[] = ["card", "shape", "frame"];

/** A line / arrow endpoint glued to one perimeter port; the endpoint follows the target when it moves or resizes. */
export interface ArrowBinding {
  readonly targetKind: BindTargetKind;
  readonly targetId: string;
  readonly anchor: SnapAnchor;
}
export type FillStyle = "none" | "hachure" | "cross-hatch" | "solid";
/** Canvas text typeface (`fontFamily` on the wire); absent means `excalidraw`, the hand-drawn Excalifont. */
export const TEXT_FONT_FAMILIES = ["excalidraw", "sans", "mono"] as const;
export type TextFontFamily = (typeof TEXT_FONT_FAMILIES)[number];
export type LineRouting = "straight" | "curved" | "elbow";

export type InkShape =
  | (InkBase & { readonly kind: "stroke"; readonly points: readonly InkPoint[]; readonly size: number })
  | (InkBase & {
      readonly kind: RoughKind;
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly fillStyle?: FillStyle;
      /** Line / arrow only: quadratic Bezier control point in world units. */
      readonly curve?: Point;
      /** Line / arrow only: absent means straight, or curved when `curve` is set. */
      readonly routing?: LineRouting;
      /** Line / arrow only: absent means `sketchy`. */
      readonly strokeStyle?: ArrowStyle;
      /** Line / arrow only: the item `(x1, y1)` is glued to. */
      readonly startBinding?: ArrowBinding;
      /** Line / arrow only: the item `(x2, y2)` is glued to. */
      readonly endBinding?: ArrowBinding;
    })
  | (InkBase & {
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly size: number;
      readonly fontFamily?: TextFontFamily;
    });

/** Architectural grouping frame drawn under cards and ink. */
export interface CanvasFrame {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type AgentPrimitiveKind = "frame" | "rect" | "diamond" | "ellipse" | "line" | "arrow" | "text";

/** Agent-drawn canvas primitive from `canvas_draw`; lines run from (x, y) to (x + w, y + h). */
export interface AgentPrimitive {
  readonly id: string;
  readonly kind: AgentPrimitiveKind;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly text?: string;
  readonly routing?: LineRouting;
  readonly fillStyle?: FillStyle;
  /** Text primitives only; absent means `excalidraw`. */
  readonly fontFamily?: TextFontFamily;
  readonly color: string;
}

export interface Board {
  readonly cards: readonly Card[];
  readonly frames: readonly CanvasFrame[];
  readonly edges: readonly Edge[];
  readonly marks: readonly Mark[];
  readonly ink: readonly InkShape[];
  /** Server-owned agent primitives; never part of the human's undo history edits. */
  readonly primitives?: readonly AgentPrimitive[];
  readonly seq: number;
}

export type Tool =
  | "select"
  | "pen"
  | "arrow"
  | "note"
  | "hand"
  | "rect"
  | "diamond"
  | "oval"
  | "line"
  | "text"
  | "erase"
  | "frame"
  | "autoshape"
  | "laser"
  | "bucket"
  | "lasso";

/**
 * `connecting` is the first attempt; `reconnecting` is a link that worked (or a board that loaded) and dropped;
 * `offline` is a board that never loaded and cannot reach the server.
 */
export type ConnectionStatus = "connecting" | "live" | "reconnecting" | "offline";
