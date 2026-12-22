import { HEX_COLOR_RE } from "../../../../src/domain/board-values";
import { ARROWHEADS, FILL_STYLES, TEXT_ALIGNS, STROKE_STYLES } from "../../../../src/domain/geo";
import { isObj, type Loose } from "../loose";
import { isPoint } from "./wireFields";
import type { FillStyle, RichTextRun, TextStyle, LineStyle } from "../../types";
import { TEXT_FONT_FAMILIES } from "../../../../src/domain/text-fonts";

export function lineStyle(value: Loose): LineStyle {
  const arrowheadStart = ARROWHEADS.find(h => h === value.arrowheadStart);
  const arrowheadEnd = ARROWHEADS.find(h => h === value.arrowheadEnd);
  return {
    ...(arrowheadStart && { arrowheadStart }),
    ...(arrowheadEnd && { arrowheadEnd }),
    ...(value.spline === "line" || value.spline === "cubic" ? { spline: value.spline } : {}),
    ...(Array.isArray(value.waypoints) && value.waypoints.every(isPoint) ? { waypoints: value.waypoints } : {}),
  };
}

function isRun(r: unknown): r is RichTextRun {
  return isObj(r) && typeof r.text === "string" && ["bold", "italic", "strike", "underline", "code"].every(k => r[k] === undefined || typeof r[k] === "boolean");
}

export function textStyle(value: Loose): TextStyle {
  const align = TEXT_ALIGNS.find(a => a === value.align);
  const verticalAlign = TEXT_ALIGNS.find(a => a === value.verticalAlign);
  return {
    ...optionalFontFamily(value.fontFamily),
    ...(align && { align }),
    ...(verticalAlign && { verticalAlign }),
    ...(typeof value.autoSize === "boolean" ? { autoSize: value.autoSize } : {}),
    ...(typeof value.labelColor === "string" && HEX_COLOR_RE.test(value.labelColor) ? { labelColor: value.labelColor } : {}),
    ...(Array.isArray(value.richText) && value.richText.every(isRun) ? { richText: value.richText } : {}),
  };
}

function optionalFontFamily(value: unknown) {
  const fontFamily = TEXT_FONT_FAMILIES.find((candidate) => candidate === value);
  return fontFamily ? { fontFamily } : {};
}

export function toFillStyle(value: Loose): FillStyle | undefined {
  if (FILL_STYLES.includes(value.fillStyle as FillStyle)) return value.fillStyle as FillStyle;
  return value.fill === true ? "hachure" : undefined;
}

export function strokeStyleField(value: unknown) {
  const strokeStyle = STROKE_STYLES.find((style) => style === value);
  return strokeStyle ? { strokeStyle } : {};
}
