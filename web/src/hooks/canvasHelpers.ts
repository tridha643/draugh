import type { DialogMode } from "../components/GenerateDialog";
import { primitiveFrames, primitiveToInk } from "../engine/agentCanvas";
import type { Camera } from "../engine/camera";
import { unionBoundsOrNull, containsPoint, boundsIntersect } from "../engine/planeGeometry";
import type { FrameClock } from "../engine/frameBatch";
import { clearNoteSpot, noteSizeOf } from "../engine/notePlacement";
import { notePosition, targetLookup, type TargetBoard } from "../engine/noteTargetBounds";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import type { RigHandle } from "../engine/rigHandles";
import { isApplePlatform, keyLabel } from "../engine/shortcuts";
import { isLineInk } from "../engine/lineBindings";
import { targetKey } from "../engine/snapTargets";
import type { SnapHit } from "../engine/snap";
import type {
  AgentPrimitive,
  Board,
  Card,
  Edge,
  Frame,
  InkShape,
  Mark,
  RoughKind,
  Tool,
} from "../types";
import type { TextFontFamily } from "../../../src/domain/text-fonts";
import type { Bounds, Point } from "../../../src/domain/geo";

export type Drawer = "activity" | "timeline";
export type Popover = "search" | "overflow" | DialogMode;
export type OverlayModal = "palette" | "shortcuts";

export interface WorkspaceNav {
  readonly boards: readonly { readonly id: string; readonly name: string; readonly project: string }[];
  readonly onSelectBoard: (id: string) => void;
  readonly onOpenFeed: () => void;
  readonly onToggleSidebar: () => void;
}

export interface SelectionSnapshot {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly notes: ReadonlySet<string>;
  readonly frame: string | null;
  readonly edge: string | null;
}

export interface SelectAllSnapshot {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly notes: ReadonlySet<string>;
}

export interface TextDraft {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly editId?: string;
  readonly text?: string;
  readonly size?: number;
  readonly fontFamily?: TextFontFamily;
}

export const LARGE_BOARD_CARDS = 20;
const HYDRATE_BATCH = 12;
const HYDRATE_OVERSCAN_RATIO = 0.3;

const hydratesOnSight = (card: Card): boolean =>
  card.kind !== "x-post" && card.kind !== "image" && card.kind !== "trace";

export function nextHydrationBatch(
  cards: readonly Card[], mounted: ReadonlySet<string>, view: Bounds, focused: ReadonlySet<string>,
) {
  const ids = new Set<string>();
  const visible: string[] = [];
  const nearby: string[] = [];
  const dx = view.w * HYDRATE_OVERSCAN_RATIO;
  const dy = view.h * HYDRATE_OVERSCAN_RATIO;
  const overscan = { x: view.x - dx, y: view.y - dy, w: view.w + 2 * dx, h: view.h + 2 * dy };
  for (const card of cards) {
    if (!hydratesOnSight(card)) continue;
    if (cards.length < LARGE_BOARD_CARDS || mounted.has(card.id) || focused.has(card.id)) ids.add(card.id);
    else if (boundsIntersect(card.frame, view)) visible.push(card.id);
    else if (boundsIntersect(card.frame, overscan)) nearby.push(card.id);
  }
  const pending = visible.concat(nearby);
  for (const id of pending.slice(0, HYDRATE_BATCH)) ids.add(id);
  return { ids, more: pending.length > HYDRATE_BATCH };
}

export const ANIMATION_FRAMES: FrameClock = {
  request: (run) => requestAnimationFrame(run),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export const PEN_PX = 5;
export const EDGE_TOOLBAR_GAP_PX = 12;
export const NO_SHAPES: readonly InkShape[] = [];
export const NO_NOTES: ReadonlySet<string> = new Set();
export const NO_PRIMITIVES: readonly AgentPrimitive[] = [];
export const NO_HITS: readonly SnapHit[] = [];

export const TEXT_PX = 24;
export const ERASE_PX = 8;
export const DRAG_SLOP_PX = 3;
export const DOUBLE_TAP_MS = 350;
export const CAMERA_SETTLE_MS = 120;
export const CAMERA_SAVE_MS = 150;
export const PICKED_NOTE_DX = 32;
export const NOTE_SNAP_PX = 24;
export const MARGIN_NOTE_GAP = 32;

export const SHAPE_TOOLS: Partial<Record<Tool, RoughKind>> = {
  rect: "rect",
  diamond: "diamond",
  oval: "ellipse",
  line: "line",
  arrow: "arrow",
};

export const AUTO_SELECT: ReadonlySet<Tool> = new Set([
  "rect",
  "diamond",
  "oval",
  "line",
  "arrow",
  "text",
  "note",
  "frame",
  "autoshape",
]);

export const IMAGE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";
export const IMAGE_MAX_PX = 480;
export const CONNECTION_GRACE_MS = 600;
export const MOD_KEY = isApplePlatform(navigator.platform) ? "⌘" : "Ctrl";
export const shortcutLabel = (mac: string): string => keyLabel(mac, MOD_KEY === "⌘");
export const DIVE_MARK_SETTLE_MS = 320;
export const ENGAGED_HINT = "Interacting with the card · Esc to exit";
export const INSPECT_HINT = "Click an element to pin a note · Esc to cancel";
export const INK_HIT_PX = 6;
export const EDGE_HIT_PX = 6;
export const FRAME_EDGE_HIT_PX = 16;
export const ZOOM_FAR = 0.45;
export const SNIPPET_W_PX = 520;
export const SNIPPET_H_PX = 360;
export const SNIPPET_GAP_PX = 40;
export const SERVER_X_CARD_SLOT = { w: 440, h: 300, gap: 32 } as const;
export const EMBED_PX = { w: 640, h: 400 } as const;
export const SIDEBAR_INSET_PX = 260;
export const ACTIVITY_INSET_PX = 320;
export const HOVER_INTENT_MS = 180;
export const TIDY_SPRING_MS = 420;
export const FLING_STALE_MS = 50;

export const ARROW_KEYS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

export const RESIZE_HINT = "Shift ratio · Alt center";
export const RIG_HINTS: Partial<Record<RigHandle, string>> = {
  rotate: "Shift snaps 15°",
  start: "Shift snaps 15°",
  end: "Shift snaps 15°",
  mid: "Alt-drag to add a point · Double-click to straighten",
  s: "Drag to resize · Double-click to fit content",
  n: "Drag to resize · Double-click to fit content",
};

export const TOOL_HINTS: Partial<Record<Tool, string>> = {
  arrow: "Drag card → card to connect · ends snap to ports",
  line: "Ends snap to ports · Alt-drag a handle to add a point",
  autoshape: "Sketch any shape — snaps on release",
  frame: "Drag to frame a region",
  highlighter: "Drag to highlight · Esc to finish",
  laser: "Hold and sweep to point",
  lasso: "Loop around items to select",
  bucket: "Click a closed shape to fill",
};

const VIDEO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};
const SUPPORTED_VIDEO_MIMES = new Set(Object.values(VIDEO_MIME_BY_EXT));

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function newSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) return false;
  return element.isContentEditable || element.tagName === "INPUT" || element.tagName === "TEXTAREA";
}

export function sameSet(first: ReadonlySet<string>, second: ReadonlySet<string>): boolean {
  if (first.size !== second.size) return false;
  for (const item of first) {
    if (!second.has(item)) return false;
  }
  return true;
}

export function worldToScreenBox(bounds: Bounds, camera: Camera): Bounds {
  return {
    x: bounds.x * camera.z + camera.x,
    y: bounds.y * camera.z + camera.y,
    w: bounds.w * camera.z,
    h: bounds.h * camera.z,
  };
}

export function snapHitsKey(hits: readonly SnapHit[]): string {
  return hits.map((hit) => `${targetKey(hit.target.kind, hit.target.id)}:${hit.anchor}`).join("|");
}

export function noteObstacles(board: TargetBoard & Pick<Board, "marks">): Bounds[] {
  const targets = targetLookup(board);
  const notes = board.marks.flatMap((mark) => {
    const position = mark.status === "resolved" ? null : notePosition(mark, targets);
    return position ? [{ ...position, ...noteSizeOf(mark.note) }] : [];
  });
  return [...board.cards.map((card) => card.frame), ...notes];
}

export function noteSpotBeside(box: Bounds, world: Point, taken: readonly Bounds[]): Point {
  const onObject = (box.w === 0 && box.h === 0) || containsPoint(box, world);
  if (!onObject) return world;
  const y =
    box.h === 0
      ? box.y + MARGIN_NOTE_GAP / 2
      : Math.min(Math.max(world.y, box.y), box.y + box.h);
  return clearNoteSpot({ x: box.x + box.w + MARGIN_NOTE_GAP, y }, taken);
}

export function boardBounds(board: Board): Bounds | null {
  const targets = targetLookup(board);
  const notes = board.marks.flatMap((mark) => {
    const position = mark.status === "resolved" ? null : notePosition(mark, targets);
    return position ? [{ ...position, ...noteSizeOf(mark.note) }] : [];
  });
  const primitives = board.primitives ?? NO_PRIMITIVES;
  const agentBounds: Bounds[] = [
    ...primitiveFrames(primitives),
    ...primitives.flatMap((primitive) => {
      const ink = primitiveToInk(primitive);
      return ink ? [inkShapeBounds(ink)] : [];
    }),
  ];
  return unionBoundsOrNull([
    ...board.cards.map((card) => card.frame),
    ...board.frames,
    ...board.ink.map(inkShapeBounds),
    ...agentBounds,
    ...notes,
  ]);
}

export function nextMarkLabel(marks: readonly Mark[]): string {
  const highest = marks.reduce(
    (max, mark) => Math.max(max, Number(/\d+/.exec(mark.label)?.[0] ?? 0)),
    0,
  );
  return `#m${highest + 1}`;
}

export function visibleInk(board: Board): InkShape[] {
  const resolvedIds = new Set(
    board.marks.filter((mark) => mark.status === "resolved").map((mark) => mark.id),
  );
  if (resolvedIds.size === 0) return board.ink.slice();
  return board.ink.filter((shape) => !shape.markId || !resolvedIds.has(shape.markId));
}

export function withRig(
  board: Board,
  result: { readonly cards: readonly Card[]; readonly shapes: readonly InkShape[] },
): Board {
  if (result.cards === board.cards && result.shapes === board.ink) return board;
  return { ...board, cards: result.cards, ink: result.shapes };
}

export function isShapeBigEnough(shape: InkShape, zoom: number): boolean {
  if (shape.kind === "stroke") return shape.points.length > 1;
  if (shape.kind === "text") return shape.text.length > 0;
  return Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) * zoom >= 4;
}

export function patchEdge(
  board: Board,
  edgeIdToPatch: string,
  patch: Partial<Pick<Edge, "style" | "routing" | "color" | "bend">>,
): Board | null {
  const edge = board.edges.find((candidate) => candidate.id === edgeIdToPatch);
  if (!edge) return null;
  const next = Object.fromEntries(
    Object.entries({ ...edge, ...patch }).filter(([, value]) => value !== undefined),
  ) as unknown as Edge;
  if (JSON.stringify(next) === JSON.stringify(edge)) return null;
  return {
    ...board,
    edges: board.edges.map((candidate) => (candidate.id === edgeIdToPatch ? next : candidate)),
  };
}

export function carriedKeys(
  cardIds: Iterable<string>,
  inkIds: Iterable<string>,
  frameIds: Iterable<string> = [],
): Set<string> {
  return new Set([
    ...[...cardIds].map((id) => targetKey("card", id)),
    ...[...inkIds].map((id) => targetKey("shape", id)),
    ...[...frameIds].map((id) => targetKey("frame", id)),
  ]);
}

export function lineIdsIn(ink: readonly InkShape[], ids: ReadonlySet<string>): Set<string> {
  return new Set(ink.filter((shape) => ids.has(shape.id) && isLineInk(shape)).map((shape) => shape.id));
}

export function findFreeCardFrame(
  cards: readonly Card[],
  center: Point,
  width: number,
  height: number,
  gap: number,
  heightMode: Frame["heightMode"] = "auto",
): Frame {
  let frame: Frame = { x: center.x - width / 2, y: center.y - height / 2, w: width, h: height, heightMode };
  for (let attempt = 0; attempt < 8; attempt++) {
    if (!cards.some((other) => boundsIntersect(other.frame, frame))) break;
    frame = { ...frame, x: frame.x + width + gap };
  }
  return frame;
}

export function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

export async function imageSize(file: Blob): Promise<{ w: number; h: number }> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = { w: bitmap.width, h: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { w: IMAGE_MAX_PX, h: 320 };
  }
}

export function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((file) => file.type.startsWith("image/"));
}

export function videoMimeFor(file: File): string | null {
  const direct = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (SUPPORTED_VIDEO_MIMES.has(direct)) return direct;
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return VIDEO_MIME_BY_EXT[extension] ?? null;
}

export function videoFiles(
  list: FileList | null | undefined,
): { file: File; mimeType: string }[] {
  return [...(list ?? [])].flatMap((file) => {
    const mimeType = videoMimeFor(file);
    return mimeType ? [{ file, mimeType }] : [];
  });
}
