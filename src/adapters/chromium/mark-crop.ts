import { Option, Schema } from "effect";
import { refBounds, unionBounds } from "../../domain/placement.ts";
import { shapeBounds } from "../../domain/canvas.ts";
import { MAX_VIEWPORT } from "../../domain/card-layout.ts";
import type { Bounds } from "../../domain/geo.ts";
import type { BoardState, CardRecord, Palette } from "../../domain/board.ts";
import type { CanvasShape } from "../../domain/canvas-shapes.ts";
import type { MarkRecord, MarkTarget } from "../../domain/mark-record.ts";
import { escapeHtml } from "../../domain/html-escape.ts";
import { FULL_SNAPSHOT_SCALE, type SnapshotScale } from "../../domain/snapshot-scale.ts";
import { ARROW_DEFS } from "../card-render/surface-kit.ts";
import { paletteCss } from "../card-render/palette-tokens.ts";
import { cardBody, htmlKitHead, richHead } from "../card-render/card-html.ts";
import { APPLE_FONT_STAND_IN } from "./card-fonts.ts";
import { canvasSvg, canvasShapeSvg } from "./canvas-shot.ts";

export const DEVICE_SCALE_FACTOR = 2;
const CROP_PADDING = 24;
export const SHOT_SIDE = 1_568;
export const ASSET_ORIGIN = "https://capture.invalid";

const viewportSize = (px: number): number => Math.min(MAX_VIEWPORT, Math.max(1, Math.ceil(px)));

export interface RenderJob {
  readonly html: string;
  readonly width: number;
  readonly height: number;
}

const MARK_COLOR = {
  light: "#d62839",
  peach: "#d62839",
  black: "#f43f5e",
  night: "#f43f5e",
  claude: "#f43f5e",
} satisfies Record<Palette, string>;

const HEAD_RE = /<head\b[^>]*>/i;
const BODY_RE = /<body\b[^>]*>/i;

const imageFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      url: Schema.optionalKey(Schema.String),
      alt: Schema.optionalKey(Schema.String),
    }),
  ),
);

type PrintableCard = Pick<CardRecord, "id" | "kind" | "content" | "title" | "kits" | "meta">;

const imageBody = (card: PrintableCard): string => {
  const { url, alt: description } = Option.getOrUndefined(imageFields(card.content)) ?? {};
  const alt = escapeHtml(description || card.title);
  if (!url?.startsWith("/a/"))
    return `<article style="padding:16px;font:16px/1.5 system-ui;white-space:pre-wrap">${alt}</article>`;
  return `<img style="width:100%;height:100vh;object-fit:contain" src="${ASSET_ORIGIN}${escapeHtml(url)}" alt="${alt}">`;
};

const APPLY_PROPS = `<script>addEventListener("DOMContentLoaded", () => {
  try {
    const { controls, values = {} } = JSON.parse(document.getElementById("draugh-props").textContent);
    const detail = Object.fromEntries(controls.map((c) => [c.key, Object.hasOwn(values, c.key) ? values[c.key] : c.default]));
    dispatchEvent(new CustomEvent("draugh:props", { detail }));
  } catch {}
});</script>`;

export const cardMarkup = async (card: PrintableCard, palette: Palette): Promise<string> => {
  const style = `<style id="desk-palette">${paletteCss(palette)}</style>${APPLE_FONT_STAND_IN}`;
  const body =
    card.kind === "image" ? imageBody(card) : await cardBody(card, card.kind === "trace" ? "" : ASSET_ORIGIN);
  if (card.kind === "html") {
    const prelude = style + htmlKitHead(card) + (card.content.includes("draugh-props") ? APPLY_PROPS : "");
    if (HEAD_RE.test(body)) {
      return body.replace(HEAD_RE, (head) => `${head}${prelude}`).replace(BODY_RE, (tag) => `${tag}${ARROW_DEFS}`);
    }
    return `${prelude}${ARROW_DEFS}${body}`;
  }
  return `<!doctype html><html><head><meta charset="utf-8">${style}${richHead(card.kind)}</head><body>${body}</body></html>`;
};

type Shape = MarkRecord["shapes"][number];
type Stroke = MarkRecord["strokes"][number];

const SHAPE_MARKUP = {
  rect: (s: Shape, fill: string) =>
    `<rect x="${Math.min(s.x, s.x + s.w)}" y="${Math.min(s.y, s.y + s.h)}" width="${Math.abs(s.w)}" height="${Math.abs(s.h)}" fill="${fill}"/>`,
  ellipse: (s: Shape, fill: string) =>
    `<ellipse cx="${s.x + s.w / 2}" cy="${s.y + s.h / 2}" rx="${Math.abs(s.w) / 2}" ry="${Math.abs(s.h) / 2}" fill="${fill}"/>`,
  line: (s: Shape) => `<line x1="${s.x}" y1="${s.y}" x2="${s.x + s.w}" y2="${s.y + s.h}"/>`,
  arrow: (s: Shape) =>
    `<line x1="${s.x}" y1="${s.y}" x2="${s.x + s.w}" y2="${s.y + s.h}" marker-end="url(#desk-arrow)"/>`,
} satisfies Record<Shape["shape"], (s: Shape, fill: string) => string>;

const strokeMarkup = (stroke: Stroke): string => {
  const [first, ...rest] = stroke.points;
  if (first === undefined) return "";
  const d = [`M${first.x} ${first.y}`, ...rest.map((p) => `L${p.x} ${p.y}`)].join(" ");
  return `<path d="${d}" fill="none" stroke-width="${stroke.size}"/>`;
};

export const cropBoxOf = (target: MarkTarget): MarkTarget => ({
  cardId: target.cardId,
  x: target.x - CROP_PADDING,
  y: target.y - CROP_PADDING,
  w: Math.max(target.w, 1) + CROP_PADDING * 2,
  h: Math.max(target.h, 1) + CROP_PADDING * 2,
});

export const markOverlaySvg = (mark: MarkRecord, palette: Palette, box: MarkTarget): string => {
  const color = MARK_COLOR[palette];
  const fill = (s: Shape) => (s.hachure ? color : "none");
  const picked =
    mark.target.element?.rect === undefined
      ? ""
      : `<rect x="${mark.target.x}" y="${mark.target.y}" width="${mark.target.w}" height="${mark.target.h}" fill="none"/>`;
  const shapes = mark.shapes.map((s) => SHAPE_MARKUP[s.shape](s, fill(s))).join("");
  const strokes = mark.strokes.map(strokeMarkup).join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box.w}" height="${box.h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}">`,
    `<defs><marker id="desk-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${color}"/></marker></defs>`,
    `<g stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill-opacity="0.18">${picked}${shapes}${strokes}</g>`,
    `</svg>`,
  ].join("");
};

const cropTarget = (mark: MarkRecord, card: CardRecord | null, board: BoardState): MarkTarget => {
  const { target } = mark;
  const rect = target.element?.rect;
  if (rect && card) return { ...target, ...rect, x: card.frame.x + rect.x, y: card.frame.y + rect.y };
  if (mark.shapes.length + mark.strokes.length) return target;
  if (target.ref) return { ...target, ...refBounds(board, target.ref) };
  if (card && target.w === card.frame.w && target.h === card.frame.h) return { ...target, ...card.frame };
  return target;
};

export const sceneSize = (bounds: Bounds) => {
  const max = SHOT_SIDE / DEVICE_SCALE_FACTOR;
  const scale = Math.min(1, max / Math.max(bounds.w, bounds.h));
  const width = Math.max(1, Math.min(max, Math.ceil(bounds.w * scale)));
  const height = Math.max(1, Math.min(max, Math.ceil(bounds.h * scale)));
  return { width, height, scale };
};

export const sceneJob = (size: ReturnType<typeof sceneSize>, palette: Palette, content: string): RenderJob => {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${paletteCss(palette)}
    body{overflow:hidden}main{position:relative;transform-origin:0 0;transform:scale(${size.scale})}
    iframe,svg{position:absolute;left:0;top:0;border:0}</style></head><body><main>${content}</main></body></html>`;
  return { html, width: size.width, height: size.height };
};

const cardFrameHtml = async (card: CardRecord, palette: Palette, left: number, top: number): Promise<string> =>
  `<iframe sandbox="allow-scripts" srcdoc="${escapeHtml(await cardMarkup(card, palette))}" style="left:${left}px;top:${top}px;width:${card.frame.w}px;height:${card.frame.h}px"></iframe>`;

export const layoutJob = async (card: CardRecord, palette: Palette, width?: number): Promise<RenderJob> => {
  const w = viewportSize(width ?? card.frame.w);
  const h = viewportSize(card.frame.h);
  const frame = await cardFrameHtml({ ...card, frame: { ...card.frame, w, h } }, palette, 0, 0);
  return sceneJob({ width: w, height: h, scale: 1 }, palette, frame);
};

export const cardJob = async (card: CardRecord, palette: Palette, snapshotScale: SnapshotScale): Promise<RenderJob> => {
  const { w, h } = card.frame;
  if (snapshotScale === FULL_SNAPSHOT_SCALE)
    return { html: await cardMarkup(card, palette), width: viewportSize(w), height: viewportSize(h) };
  const scale = snapshotScale / DEVICE_SCALE_FACTOR;
  const size = { width: viewportSize(w * scale), height: viewportSize(h * scale), scale };
  return sceneJob(size, palette, await cardFrameHtml(card, palette, 0, 0));
};

const linkedInk = (shape: CanvasShape, frame: Bounds, color: string) => {
  const bounds = shapeBounds(shape);
  const anchor = shape.sectionAnchor;
  const x = anchor ? frame.x + anchor.fallbackDocX : bounds.x;
  const y = anchor ? frame.y + anchor.fallbackDocY : bounds.y;
  return {
    bounds: { ...bounds, x, y },
    svg: `<g transform="translate(${x - bounds.x} ${y - bounds.y})">${canvasShapeSvg({ ...shape, color })}</g>`,
  };
};

export const markCropJob = async (mark: MarkRecord, board: BoardState): Promise<RenderJob> => {
  const card = board.cards.find((item) => item.id === mark.target.cardId) ?? null;
  const { palette } = board;
  const linked =
    card === null
      ? []
      : board.canvasShapes
          .filter((s) => s.markId === mark.id)
          .map((s) => linkedInk(s, card.frame, MARK_COLOR[palette]));
  const target = linked.length
    ? { cardId: mark.target.cardId, ...unionBounds(linked.map((s) => s.bounds)) }
    : cropTarget(mark, card, board);
  const box = cropBoxOf(target);
  const background =
    card === null
      ? canvasSvg(board, box)
      : await cardFrameHtml(card, palette, card.frame.x - box.x, card.frame.y - box.y);
  const overlay = linked.length
    ? `<svg width="${box.w}" height="${box.h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" fill="none" stroke="currentColor" stroke-linecap="round">${linked.map((s) => s.svg).join("")}</svg>`
    : markOverlaySvg({ ...mark, target }, palette, box);
  return sceneJob(sceneSize(box), palette, background + overlay);
};
