import type { PropView } from "./engine/propView";
import type { BindTargetKind, CardKind, HeightMode, LineRouting, MarkTargetKind, MarkTone, SnapAnchor } from "../../src/domain/board-values";
import type { ARROWHEADS, Bounds, FILL_STYLES, TEXT_ALIGNS, Point, PRIMITIVE_KINDS, ROUGH_KINDS, STROKE_STYLES } from "../../src/domain/geo";
import type { TextFontFamily } from "../../src/domain/text-fonts";

export interface Frame extends Bounds {
  readonly heightMode?: HeightMode;
}

export interface XAuthor {
  readonly name: string;
  readonly handle: string;
  readonly avatarUrl?: string;
}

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
  readonly article?: { readonly title: string; readonly excerpt: string; readonly markdown?: string };
  readonly mediaUrls: readonly string[];
  readonly media?: readonly XMedia[];
  readonly snapshot?: XSnapshot;
  readonly pending?: boolean;
}

export interface ImageContent {
  readonly url: string;
  readonly alt: string;
  readonly naturalWidth?: number;
  readonly naturalHeight?: number;
  readonly caption?: string;
}

export interface Card {
  readonly id: string;
  readonly transient?: true;
  readonly kind: CardKind;
  readonly title: string;
  readonly rev: number;
  readonly frame: Frame;
  readonly order: number;
  readonly url?: string;
  readonly pngUrl?: string;
  readonly x?: XPost;
  readonly image?: ImageContent;
  readonly srcdoc?: string;
  readonly component?: string;
}

export type ArrowStyle = (typeof STROKE_STYLES)[number];

export interface Edge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly style?: ArrowStyle;
  readonly routing?: LineRouting;
  readonly color?: string;
  readonly bend?: Point;
}

export type MarkDisplayStatus = "open" | "seen" | "working" | "addressed" | "resolved";

export interface MarkNoteData {
  readonly text: string;
  readonly dx: number;
  readonly dy: number;
  readonly tone?: MarkTone;
  readonly w?: number;
  readonly h?: number;
}

export interface MarkElement {
  readonly view?: PropView;
  readonly selector: string;
  readonly tag: string;
  readonly textSnippet: string;
  readonly outerHtmlSnippet: string;
  readonly styles?: Readonly<Record<string, string>>;
  readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

export interface MarkTargetRef {
  readonly kind: MarkTargetKind;
  readonly id: string;
}

export interface MarkReply {
  readonly instance: string;
  readonly body: string;
  readonly status?: string;
  readonly at?: string;
}

export interface Mark {
  readonly id: string;
  readonly label: string;
  readonly cardId: string | null;
  readonly targetRef?: MarkTargetRef;
  readonly status: MarkDisplayStatus;
  readonly note?: MarkNoteData;
  readonly clientKey?: string;
  readonly replies?: readonly MarkReply[];
  readonly element?: MarkElement;
  readonly authorKind?: "agent";
  readonly submittedAt?: string | null;
  readonly author?: string;
  readonly lineRange?: LineRange;
}

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export type InkPoint = readonly [number, number, number];

export interface SectionAnchor {
  readonly selector: string;
  readonly textSnippet?: string;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly fallbackDocX: number;
  readonly fallbackDocY: number;
  readonly fitPadding?: number;
}

export interface CanvasMembership {
  readonly groupId?: string;
  readonly parentId?: string;
  readonly locked?: boolean;
}
export type Arrowhead = (typeof ARROWHEADS)[number];
export type TextAlign = (typeof TEXT_ALIGNS)[number];
export interface RichTextRun {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strike?: boolean;
  readonly code?: boolean;
}
export interface TextStyle {
  readonly fontFamily?: TextFontFamily;
  readonly richText?: readonly RichTextRun[];
  readonly align?: TextAlign;
  readonly verticalAlign?: TextAlign;
  readonly labelColor?: string;
  readonly autoSize?: boolean;
}
export interface LineStyle {
  readonly arrowheadStart?: Arrowhead;
  readonly arrowheadEnd?: Arrowhead;
  readonly waypoints?: readonly Point[];
  readonly spline?: "line" | "cubic";
}

export type ClockwiseRadians = number;

interface InkBase extends CanvasMembership {
  readonly id: string;
  readonly seed: number;
  readonly markId?: string;
  readonly cardId?: string;
  readonly sectionAnchor?: SectionAnchor;
  readonly rotation?: ClockwiseRadians;
  readonly color?: string;
  readonly strokeWidth?: number;
  readonly opacity?: number;
}

export type RoughKind = (typeof ROUGH_KINDS)[number];

export interface ArrowBinding {
  readonly targetKind: BindTargetKind;
  readonly targetId: string;
  readonly anchor: SnapAnchor;
}
export type FillStyle = (typeof FILL_STYLES)[number];

export type InkShape =
  | (InkBase & { readonly kind: "stroke"; readonly points: readonly InkPoint[]; readonly size: number; readonly highlighter?: boolean })
  | (InkBase & LineStyle & TextStyle & {
      readonly kind: RoughKind;
      readonly label?: string;
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly fillStyle?: FillStyle;
      readonly curve?: Point;
      readonly routing?: LineRouting;
      readonly strokeStyle?: ArrowStyle;
      readonly startBinding?: ArrowBinding;
      readonly endBinding?: ArrowBinding;
    })
  | (InkBase & TextStyle & {
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly size: number;
    });

export interface CanvasFrame extends CanvasMembership {
  readonly clip?: boolean;
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type AgentPrimitiveKind = (typeof PRIMITIVE_KINDS)[number];

export interface AgentPrimitive extends LineStyle, TextStyle {
  readonly id: string;
  readonly kind: AgentPrimitiveKind;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly text?: string;
  readonly strokeStyle?: ArrowStyle;
  readonly routing?: LineRouting;
  readonly fillStyle?: FillStyle;
  readonly color: string;
}

export interface Board {
  readonly cards: readonly Card[];
  readonly frames: readonly CanvasFrame[];
  readonly edges: readonly Edge[];
  readonly marks: readonly Mark[];
  readonly ink: readonly InkShape[];
  readonly primitives?: readonly AgentPrimitive[];
  readonly seq: number;
}

export type Tool =
  | "select"
  | "pen"
  | "highlighter"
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

export type ConnectionStatus = "connecting" | "live" | "reconnecting" | "offline" | "denied";
