import { Schema } from "effect";
import type { CardId } from "./board-ids.ts";
import { cappedString, MarkElement } from "./mark-record.ts";
import type { Bounds } from "./geo.ts";

export const MAX_VIEWPORT = 4_096;
export const LayoutOptions = Schema.Struct({
  width: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 160, maximum: MAX_VIEWPORT })))),
  selector: Schema.optionalKey(MarkElement.fields.selector.pipe(Schema.check(Schema.isMinLength(1)))),
  crop: Schema.optionalKey(Schema.Boolean),
});
export type LayoutOptions = typeof LayoutOptions.Type;

const Rect = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, w: Schema.Finite, h: Schema.Finite });
const Axis = Schema.NullOr(Schema.Literals(["overflow", "clipped", "scroll"]));
const Overflow = Schema.Struct({
  element: cappedString(240),
  x: Axis,
  y: Axis,
  excessWidth: Schema.Int,
  excessHeight: Schema.Int,
});

export const LayoutReport = Schema.Struct({
  element: cappedString(240),
  rect: Rect,
  visibleRect: Rect,
  styles: Schema.Record(cappedString(40), cappedString(160)).pipe(Schema.check(Schema.isMaxProperties(24))),
  overflow: Schema.Array(Overflow).pipe(Schema.check(Schema.isMaxLength(20))),
  blockedAssets: Schema.Array(cappedString(240)).pipe(Schema.check(Schema.isMaxLength(20))),
  brokenAssets: Schema.Array(cappedString(240)).pipe(Schema.check(Schema.isMaxLength(20))),
  truncated: Schema.Boolean,
});
export type LayoutReport = typeof LayoutReport.Type;

export interface LayoutCapture {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly report: LayoutReport | "invalid selector" | "no matching element";
  readonly crop?: Bounds;
  readonly cropOmitted?: "no visible area" | "PNG exceeds 2 MiB";
  readonly png?: Uint8Array;
}

export interface CardLayout extends LayoutCapture {
  readonly id: CardId;
  readonly rev: number;
}
