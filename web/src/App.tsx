import { DRAWER_MAX_PX, type BoardActivity } from "./engine/workspace";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import type { WelcomeAction } from "./components/BoardWelcome";
import { CollapsibleDock, PALETTE_LABELS, PaletteSwitcher, TOOL_KEYS, ViewControls } from "./components/CollapsibleDock";
import { Presence } from "./components/motion";
import { RiggingBox, type RiggingBoxHandle, type RigReadout } from "./components/RiggingBox";
import { FrameLayer } from "./components/FrameLayer";
import type { DialogMode } from "./components/GenerateDialog";
import { LaserOverlay, type LaserOverlayHandle } from "./components/LaserOverlay";
import { Minimap, type MinimapHandle } from "./components/Minimap";
import { NoteToneBar } from "./components/NoteTones";
import type { OverflowAction } from "./engine/dockPins";
import { LineageLayer, SelectionOverlay, SnapOverlay, type SelectionOverlayHandle } from "./components/WorldOverlays";
import { Icon, MorphIcon } from "./components/icons";
import type { BoardSnapshot } from "./engine/activity";
import { edgeAt, edgeBendAt, edgeGeometry, edgePaths, noteAnchor } from "./engine/bindings";
import { branchCardIds, filterCardIds, findDirectionalCard, orderCards } from "./engine/cardOrder";
import { bottomRowStacks, connectionNotice, isBoardEmpty, stageCramped } from "./engine/chrome";
import type { CommandAction, CommandContext } from "./engine/commands";
import { liveDiveId } from "./engine/diveInk";
import { isApplePlatform, navShortcut, type NavShortcut } from "./engine/shortcuts";
import type { ToastStore } from "./engine/toasts";
import { noteTargetAt } from "./engine/noteTargets";
import { applyArrowPrefs, edgeLookFromPrefs, loadArrowPrefs, saveArrowPrefs, type ArrowPrefs } from "./engine/arrowPrefs";
import {
  agentPasteBlock,
  arrowNoteSpot,
  clearNoteSpot,
  findNote,
  leaderPath,
  loadNoteTone,
  isLocalNoteId,
  markRef,
  noteEditOutcome,
  noteFollower,
  noteKey,
  noteSendState,
  noteTargetBounds,
  targetLookup,
  notesInLasso,
  notesInRect,
  NOTE_H,
  noteOffsetAt,
  notePosition,
  noteSizeOf,
  openNoteBoxes,
  resolveNotes,
  resizeNote,
  saveNoteTone,
  sharedNoteTone,
  tabNoteSpot,
  toneField,
  toneNotes,
  type DragCarry,
  type NoteCommitVia,
  type NoteResizeEdge,
  type NoteSize,
  type TargetBoard,
  type TargetLookup,
} from "./engine/notes";
import { cardSandboxOrigin, edgeId, sandboxOrigin, type FocusTarget } from "./engine/boardSync";
import { primitiveFrames } from "./engine/agentCanvas";
import { agentCardStates } from "./engine/agentWorking";
import { PROMPT_MUTE_MS, findTrustedSourceFrame, isPromptMuted, parseBridgeMessage, mutePrompts, promptConfirmText, promptNoteText, type PickedElement, type PromptMutes } from "./engine/bridge";
import { writeClipboard } from "./engine/clipboard";
import { createFrameBatch, type FrameClock } from "./engine/frameBatch";
import { cancelGesture, createDomJournal, withoutCarried } from "./engine/gesture";
import { createLiveZoom } from "./engine/liveZoom";
import {
  applyWheel,
  cameraTransform,
  criticallyDampedGlide,
  fitBounds,
  frameToHostPoint,
  gestureCamera,
  GLIDE_OMEGA_AUTO,
  GLIDE_OMEGA_KEY,
  hasScrollRoom,
  IDENTITY,
  isDiscreteWheel,
  loadSavedCamera,
  MIN_FLING_SPEED,
  panBy,
  pinchCamera,
  resetZoom,
  resolveWheelTarget,
  retargetZoomSpring,
  saveCamera,
  screenToWorld,
  snapCameraToDpr,
  stepPanInertia,
  stepSpringCamera,
  stepZoomSpring,
  unionBounds,
  wheelZoomFactor,
  ZERO_GLIDE_VELOCITY,
  zoomLabel,
  zoomStep,
  type Camera,
  type GlideVelocity,
  type PanVelocity,
  type Viewport,
  type ViewportInsets,
  type WheelInput,
  type WheelLockState,
  type ZoomSpring,
} from "./engine/camera";
import { trackVelocity, type PointerSample } from "./engine/spring";
import { docCardId, docFileKind, docTitle, pastedDocKind, type DocKind } from "./engine/docCards";
import { embedCardHtml, inkInRegion, looksLikeHtmlSnippet, normalizeEmbedUrl, penMark, regionMark, snippetId, snippetTitle, textToDiagramPrompt, videoCardHtml, wireframePrompt } from "./engine/generate";
import {
  addFrame,
  bringToFront,
  bucketFill,
  cardAt,
  createSnapIndex,
  deleteFrame,
  deleteInk,
  eraseAt,
  frameContents,
  frameEdgeAt,
  FRAME_LABEL_H,
  historyShortcut,
  lassoSelect,
  MIN_FRAME_SIZE,
  moveFrame,
  normalizeRect,
  renameFrame,
  snapMoveIndexed,
  SNAP_THRESHOLD_PX,
  stackRanks,
  zoomShortcut,
  type Guide,
  type SnapIndex,
} from "./engine/interaction";
import {
  alignSelection,
  clampTextSize,
  distributeSelection,
  duplicateInkShapes,
  findTopInkAt,
  intersects,
  isClosedShape,
  isLineShape,
  moveEndpoint,
  nudgeSelection,
  NUDGE_STEP,
  NUDGE_STEP_SHIFT,
  reorderInkShapes,
  resizeSelection,
  restyleShape,
  rotatedShapeBounds,
  rotateSelection,
  selectInMarquee,
  selectionBounds,
  setLineRouting,
  shapeBounds,
  translateShape,
  type AlignMode,
  type DistributeAxis,
  type ReorderDirection,
  type RigHandle,
  type RigStylePatch,
} from "./engine/rigging";
import type { DiagramGraph } from "./engine/mermaid";
import {
  bindingFor,
  boundFollowers,
  createSnapTargetIndex,
  findSnapIndexed,
  followLinesShifted,
  followLinesWithOverrides,
  isLineInk,
  lineEnd,
  otherEndKey,
  placeEndpoint,
  rebindMovedLines,
  resolveBindings,
  snapLineEnds,
  snapTargets,
  SNAP_RADIUS_PX,
  targetKey,
  type LineEnd,
  type LineInk,
  type SnapHit,
  type SnapTarget,
  type SnapTargetIndex,
} from "./engine/snap";
import {
  anchorSamplePoint,
  buildDocumentAnchor,
  buildSectionAnchor,
  reconcileMovedAnchors,
  resolveBoardInk,
  shapeLivesInsideCard,
  supportsSectionAnchor,
  fitSectionShapes,
  watchListForCard,
  type CardAnchorLayout,
} from "./engine/sectionAnchor";
import { ArtifactCard, LOD_ZOOM, cardScrollState, contentHeights, currentCardScrollTop, resolveCardAnchor, scrollCard, watchCardAnchors } from "./primitives/ArtifactCard";
import { CARD_SIZE_POLICY, fitToContent, isAutoFitKind, lockResizedHeights } from "./engine/sizing";
import { ImageCard } from "./primitives/ImageCard";
import { ActiveInkOverlay, AgentInkLayer, InkLayer, type ActiveInkOverlayHandle } from "./primitives/InkLayer";
import { autoGrow, MarkNote } from "./primitives/MarkNote";
import { parseXUrl, xUrlParts } from "./engine/xUrl";
import type { AgentPrimitive, ArrowStyle, Board, Bounds, Card, CardKind, Edge, Frame, ImageContent, InkPoint, InkShape, LineRouting, Mark, MarkTone, Palette, Point, RoughKind, SectionAnchor, TextFontFamily, Tool } from "./types";
import { PALETTES } from "./types";
import { CARD_UNDO_MS, useBoardState } from "./useBoardState";

interface DragCardBinding {
  readonly id: string;
  readonly el: HTMLElement;
  readonly base: Frame;
}

interface DragNoteBinding {
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
  /** Bounds of the note's object at a drag offset. */
  readonly boundsAt: (dx: number, dy: number) => Bounds;
}

interface DragEdgeBinding {
  readonly edge: Edge;
  readonly fromMoved: boolean;
  readonly toMoved: boolean;
  readonly fromBase: Frame;
  readonly toBase: Frame;
  readonly shaftEl: SVGPathElement | null;
  readonly arrowEl: SVGPathElement | null;
  readonly midEl: SVGCircleElement | null;
}

interface PinnedShapeNote {
  readonly shapeId: string;
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGPathElement | null;
}

/** Bound arrows that ride along with a drag, previewed imperatively in ActiveInkOverlay (zero React renders). */
interface FollowPlan {
  readonly targetIndex: SnapTargetIndex;
  /** Target keys (`card:id`, `shape:id`, `frame:id`) that move with the drag. */
  readonly carried: ReadonlySet<string>;
  /** Bound line shapes following this drag. */
  readonly followers: readonly LineInk[];
  /** A lone selected line being moved: previewed imperatively so its ends can magnet-snap. */
  readonly loneLine: LineInk | null;
  /** Original `<g data-ink-id>` elements hidden via journal while the imperative preview renders them. */
  readonly hiddenEls: readonly SVGElement[];
  /** Open notes pinned to a follower or lone line so they travel smoothly too. */
  readonly pinnedNotes: readonly PinnedShapeNote[];
}

interface RigDomBindings {
  readonly targetIndex: SnapTargetIndex;
  readonly cardEls: ReadonlyMap<string, HTMLElement>;
  readonly edgeBindings: readonly DragEdgeBinding[];
  readonly followers: readonly LineInk[];
  readonly hiddenInkEls: readonly SVGElement[];
  readonly pinnedNotes: readonly { readonly mark: Mark; readonly ref: NonNullable<ReturnType<typeof markRef>>; readonly el: HTMLElement | null; readonly leaderEl: SVGPathElement | null }[];
}

interface MoveSession {
  readonly base: Board;
  readonly movingBounds: Bounds;
  readonly snapIndex: SnapIndex;
  readonly cards: DragCardBinding[];
  readonly notes: DragNoteBinding[];
  readonly edges: DragEdgeBinding[];
  /** Selected ink groups, moved by CSS transform until the single pointerup commit. */
  readonly ink: SVGElement[];
  /** Carry the rigging box with the selection (its imperative `setDragOffset`). */
  readonly carryRig: boolean;
  readonly follow: FollowPlan | null;
}

type Gesture =
  | { kind: "pan"; last: Point; xs: readonly PointerSample[]; ys: readonly PointerSample[]; velocity: PanVelocity; at: number }
  /** Two-finger touch: pinch-zoom around the midpoint and pan with it, from the camera and finger spots at touchdown. */
  | { kind: "pinch"; start: Camera; ids: readonly [number, number]; from: readonly [Point, Point] }
  | {
      kind: "move";
      ids: ReadonlySet<string>;
      inkIds: ReadonlySet<string>;
      origin: Point;
      moved: boolean;
      session: MoveSession | null;
      lastDx: number;
      lastDy: number;
      lastGuides: readonly Guide[];
    }
  | {
      kind: "rig";
      handle: RigHandle;
      origin: Point;
      base: Board;
      cardIds: ReadonlySet<string>;
      inkIds: ReadonlySet<string>;
      result: Board | null;
      /** Pre-indexed snap targets and DOM bindings built once at drag start for 0-setDraft rig frames. */
      dom: RigDomBindings;
    }
  | {
      kind: "marquee";
      origin: Point;
      last: Point;
      moved: boolean;
      base: ReadonlySet<string>;
      baseInk: ReadonlySet<string>;
      baseNotes: ReadonlySet<string>;
      /** Selection before the press, put back when Escape cancels the marquee. */
      prev: SelectionSnapshot;
    }
  | {
      kind: "draw";
      id: string;
      seed: number;
      drawKind: "stroke" | RoughKind;
      size: number;
      points: InkPoint[];
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      fill: boolean;
      /** Draw-to-shape: snap the finished stroke to a rough primitive. */
      recognize: boolean;
      /** Arrow tool: card the drag started on; releasing on another card connects them. */
      fromCard: string | null;
      /** Line / arrow: pre-indexed magnetic targets and the ports each end is snapped to. */
      targetIndex: SnapTargetIndex | null;
      startHit: SnapHit | null;
      endHit: SnapHit | null;
    }
  | {
      kind: "erase";
      result: Board;
      /** Last pointer sample already erased along; the next segment starts here. */
      last: Point;
      /** Pointer samples since the last frame, erased segment by segment so a fast swipe skips nothing. */
      trail: Point[];
      /** Ink as drawn at press time: anchored shapes at their scrolled spot, hidden ones left out. */
      visual: readonly InkShape[];
    }
  | { kind: "frame-draw"; origin: Point }
  | {
      kind: "frame-move";
      id: string;
      origin: Point;
      base: Board;
      frameBase: Bounds;
      moved: boolean;
      dx: number;
      dy: number;
      session: MoveSession | null;
      frameEl: HTMLElement | null;
      inkEls: SVGElement[];
      /** Notes pinned to the frame or to ink inside it; card notes ride `session`. */
      notes: DragNoteBinding[];
      follow: FollowPlan | null;
    }
  | { kind: "lasso"; points: Point[] }
  | { kind: "laser" }
  /** Dragging a selected edge's midpoint handle: bends the card-bound curve (or slides the elbow) via DOM journal. */
  | {
      kind: "edge-bend";
      id: string;
      base: Board;
      edge: Edge;
      from: Frame;
      to: Frame;
      shaftEl: SVGPathElement | null;
      arrowEl: SVGPathElement | null;
      midEl: SVGCircleElement | null;
      result: Board | null;
    }
  | {
      kind: "note-move";
      id: string;
      origin: Point;
      /** Note top-left at press time, in world units. */
      start: Point;
      frame: Frame | null;
      size: NoteSize;
      el: HTMLElement | null;
      leaderEl: SVGPathElement | null;
      snapIndex: SnapIndex;
      moved: boolean;
      at: Point;
      /** Shift-press: a click toggles this note in the selection instead of selecting it alone. */
      shift: boolean;
    }
  | {
      kind: "note-resize";
      id: string;
      edge: NoteResizeEdge;
      origin: Point;
      /** Note box at press time, in world units. */
      start: NoteSize;
      el: HTMLElement | null;
      size: NoteSize;
    };

/** What a marquee press cleared, so Escape can put it back. */
interface SelectionSnapshot {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly notes: ReadonlySet<string>;
  readonly frame: string | null;
  readonly edge: string | null;
}

/** Latest pointer sample of a drag, painted on the next animation frame. */
interface PendingMove {
  readonly world: Point;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** Open text input: a fresh draft at a world point, or an in-place edit of the `editId` text shape. */
interface TextDraft {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly editId?: string;
  readonly text?: string;
  readonly size?: number;
  readonly fontFamily?: TextFontFamily;
}

// Panels, dialogs, and rarely-needed card renderers open on demand, so each loads as its own chunk off first paint.
const loadCommandPalette = () => import("./components/CommandPalette").then((m) => ({ default: m.BoardCommandPalette }));
const loadSelectionToolbar = () => import("./components/SelectionToolbar").then((m) => ({ default: m.SelectionToolbar }));
const loadSearchBar = () => import("./components/SearchBar").then((m) => ({ default: m.SearchBar }));
const ActivityDrawer = lazy(() => import("./components/ActivityDrawer").then((m) => ({ default: m.ActivityDrawer })));
const AgentWorkingLayer = lazy(() => import("./components/AgentWorking").then((m) => ({ default: m.AgentWorkingLayer })));
const BoardCommandPalette = lazy(loadCommandPalette);
const BoardWelcome = lazy(() => import("./components/BoardWelcome").then((m) => ({ default: m.BoardWelcome })));
const DeepDiveModal = lazy(() => import("./components/DeepDiveModal").then((m) => ({ default: m.DeepDiveModal })));
const GenerateDialog = lazy(() => import("./components/GenerateDialog").then((m) => ({ default: m.GenerateDialog })));
const SearchBar = lazy(loadSearchBar);
const SelectionToolbar = lazy(loadSelectionToolbar);
const TraceCard = lazy(() => import("./primitives/TraceCard").then((m) => ({ default: m.TraceCard })));
const TraceTimeline = lazy(() => import("./components/TraceTimeline").then((m) => ({ default: m.TraceTimeline })));
const ShortcutsModal = lazy(() => import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })));
const XPostCard = lazy(() => import("./primitives/XPostCard").then((m) => ({ default: m.XPostCard })));

/** Boards at or above this card count defer far-offscreen iframe hydration with generous viewport overscan. */
const LARGE_BOARD_CARDS = 20;
const HYDRATE_OVERSCAN_RATIO = 1.5;

const ANIMATION_FRAMES: FrameClock = {
  request: (run) => requestAnimationFrame(run),
  cancel: (handle) => cancelAnimationFrame(handle),
};

const PEN_PX = 5;
/** Half-size of the box around a selected edge's midpoint that the edge toolbar clears. */
const EDGE_TOOLBAR_GAP_PX = 12;
const NO_SHAPES: readonly InkShape[] = [];
const NO_NOTES: ReadonlySet<string> = new Set();

/** The exact selection sets ⌘A produced; while they stay current, Delete also clears every frame. */
interface SelectAllSnapshot {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly notes: ReadonlySet<string>;
}
const TEXT_PX = 24;
const ERASE_PX = 8;
const DRAG_SLOP_PX = 3;
const DOUBLE_TAP_MS = 350;
const CAMERA_SETTLE_MS = 120;
/** Quiet period before the settled camera is written to `localStorage` (`desk.camera`). */
const CAMERA_SAVE_MS = 150;
/** Picked-element notes sit this far right of their card, at the element's height. */
const PICKED_NOTE_DX = 32;
const NO_PRIMITIVES: readonly AgentPrimitive[] = [];
const SHAPE_TOOLS: Partial<Record<Tool, RoughKind>> = { rect: "rect", diamond: "diamond", oval: "ellipse", line: "line", arrow: "arrow" };
/** Without tool lock (Q) these hand back to Select after one shape; pen, erase, laser, bucket and lasso stay armed. */
const AUTO_SELECT: ReadonlySet<Tool> = new Set(["rect", "diamond", "oval", "line", "arrow", "text", "note", "frame", "autoshape"]);
const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";
const IMAGE_MAX_PX = 480;
/** The connection pill waits this long, so a blip that heals at once never flashes it. */
const CONNECTION_GRACE_MS = 600;
const MOD_KEY = isApplePlatform(navigator.platform) ? "⌘" : "Ctrl";
/** World height of a card's title row and tools (24px tools over a 10px gap); the selection toolbar sits above it. */
const CARD_CHROME_PX = 34;
/** Wait after Deep Dive hands a card its document back before reading where its ink sits on the board. */
const DIVE_MARK_SETTLE_MS = 320;
const ENGAGED_HINT = "Interacting with the card · Esc to exit";
const INSPECT_HINT = "Click an element to pin a note · Esc to cancel";
const INK_HIT_PX = 6;
const EDGE_HIT_PX = 6;
/** Screen px either side of a frame's outline that still selects the frame. */
const FRAME_EDGE_HIT_PX = 16;
const NO_HITS: readonly SnapHit[] = [];
/** Below this zoom the board goes quiet: secondary card chrome hides unless the card is selected or hovered. */
const ZOOM_FAR = 0.45;
/** Identity of a snap preview, so pointer moves only re-render the overlay when the target or port changes. */
const hitsKey = (hits: readonly SnapHit[]): string => hits.map((h) => `${targetKey(h.target.kind, h.target.id)}:${h.anchor}`).join("|");
const SNIPPET_W_PX = 520;
const SNIPPET_H_PX = 360;
const SNIPPET_GAP_PX = 40;
/** Mirrors the server's ingest placement (`placeNewCard`) so the optimistic X card lands where the real one will. */
const X_SLOT = { w: 440, h: 300, gap: 32 } as const;
/** Web embed card size in screen px, shrunk to fit small viewports (80% wide, 70% tall). */
const EMBED_PX = { w: 640, h: 400 } as const;
/** Gestures that hide the selection toolbar from pointerdown; drags hide it once they actually move. */
const INSTANT_GESTURES: ReadonlySet<Gesture["kind"]> = new Set(["pan", "pinch", "marquee", "lasso", "draw", "erase", "frame-draw", "rig", "laser"]);

const ARROW_KEYS: Readonly<Record<string, Point>> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
const RESIZE_HINT = "Shift ratio · Alt center";
const RIG_HINTS: Partial<Record<RigHandle, string>> = {
  rotate: "Shift snaps 15°",
  start: "Shift snaps 15°",
  end: "Shift snaps 15°",
  mid: "Double-click curve handle to straighten",
  s: "Drag to resize · Double-click to fit content",
  n: "Drag to resize · Double-click to fit content",
};
const TOOL_HINTS: Partial<Record<Tool, string>> = {
  arrow: "Drag card → card to connect · ends snap to ports",
  line: "Ends snap to card, frame and shape ports",
  autoshape: "Sketch any shape — snaps on release",
  frame: "Drag to frame a region",
  laser: "Hold and sweep to point",
  lasso: "Loop around items to select",
  bucket: "Click a closed shape to fill",
};

const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
const newSeed = (): number => Math.floor(Math.random() * 2 ** 31);

const prefersReducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** A released drag-pan coasts only when the finger was still moving within this window before lift-off. */
const FLING_STALE_MS = 50;
/** Single-pointer gestures a second touch turns into a pinch: none has written to the board yet, so dropping them is clean. */
const PINCH_PREEMPTS: ReadonlySet<Gesture["kind"]> = new Set(["pan", "marquee", "lasso", "laser", "draw"]);

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  return !!el && (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

/** The right-edge drawers share one slot, so opening one closes the other. */
type Drawer = "activity" | "timeline";
/** Everything that opens above the dock shares one slot too. */
type Popover = "search" | "overflow" | DialogMode;

/** What the Quick Switcher reaches outside this board: the sidebar's boards, the feed, and the sidebar itself. */
export interface WorkspaceNav {
  readonly boards: readonly { readonly id: string; readonly name: string; readonly project: string }[];
  readonly onSelectBoard: (id: string) => void;
  readonly onOpenFeed: () => void;
  readonly onToggleSidebar: () => void;
}

/** Footprints a fresh sticky note should not land on: every card and every open note. */
function noteObstacles(board: TargetBoard & Pick<Board, "marks">): Bounds[] {
  const targets = targetLookup(board);
  const notes = board.marks.flatMap((m) => {
    const at = m.status === "resolved" ? null : notePosition(m, targets);
    return at ? [{ ...at, ...noteSizeOf(m.note) }] : [];
  });
  return [...board.cards.map((c) => c.frame), ...notes];
}
/** Note tool: clicks within this many screen px of an object pin the note to it; farther out it floats free. */
const NOTE_SNAP_PX = 24;
const MARGIN_NOTE_GAP = 32;

/**
 * Where a fresh pinned note lands: a press on the object drops it in the right margin at that height (nudged past
 * other notes and cards) so the leader stays readable; a near miss keeps the press point.
 */
function noteSpotBeside(box: Bounds, world: Point, taken: readonly Bounds[]): Point {
  const onObject = (box.w === 0 && box.h === 0) || containsPoint(box, world);
  if (!onObject) return world;
  const y = box.h === 0 ? box.y + MARGIN_NOTE_GAP / 2 : Math.min(Math.max(world.y, box.y), box.y + box.h);
  return clearNoteSpot({ x: box.x + box.w + MARGIN_NOTE_GAP, y }, taken);
}

function boardBounds(board: Board): Bounds | null {
  const targets = targetLookup(board);
  const notes = board.marks.flatMap((m) => {
    const at = m.status === "resolved" ? null : notePosition(m, targets);
    return at ? [{ ...at, ...noteSizeOf(m.note) }] : [];
  });
  return unionBounds([...board.cards.map((c) => c.frame), ...board.ink.map(shapeBounds), ...notes]);
}

function nextMarkLabel(marks: readonly Mark[]): string {
  const n = marks.reduce((max, m) => Math.max(max, Number(/\d+/.exec(m.label)?.[0] ?? 0)), 0);
  return `#m${n + 1}`;
}

/** Topmost card under `p`, else the topmost one whose frame padded by `pad` contains it. */
/** Ink that is drawn (and so selectable): everything except shapes of resolved marks. */
function visibleInk(board: Board): InkShape[] {
  const resolved = new Set(board.marks.filter((m) => m.status === "resolved").map((m) => m.id));
  return resolved.size === 0 ? board.ink.slice() : board.ink.filter((s) => !s.markId || !resolved.has(s.markId));
}

const containsPoint = (b: Bounds, p: Point): boolean => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

/** Rig result → board. */
const withRig = (board: Board, r: { readonly cards: readonly Card[]; readonly shapes: readonly InkShape[] }): Board =>
  r.cards === board.cards && r.shapes === board.ink ? board : { ...board, cards: r.cards, ink: r.shapes };

function isShapeBigEnough(shape: InkShape, z: number): boolean {
  if (shape.kind === "stroke") return shape.points.length > 1;
  if (shape.kind === "text") return shape.text.length > 0;
  return Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) * z >= 4;
}

function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

async function imageSize(file: Blob): Promise<{ w: number; h: number }> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = { w: bitmap.width, h: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { w: IMAGE_MAX_PX, h: 320 };
  }
}

const imageFiles = (list: FileList | null | undefined): File[] => [...(list ?? [])].filter((f) => f.type.startsWith("image/"));

const VIDEO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};
const SUPPORTED_VIDEO_MIMES = new Set(Object.values(VIDEO_MIME_BY_EXT));

const videoMimeFor = (file: File): string | null => {
  const direct = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (SUPPORTED_VIDEO_MIMES.has(direct)) return direct;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return VIDEO_MIME_BY_EXT[ext] ?? null;
};

const videoFiles = (list: FileList | null | undefined): { file: File; mimeType: string }[] =>
  [...(list ?? [])].flatMap((file) => {
    const mimeType = videoMimeFor(file);
    return mimeType ? [{ file, mimeType }] : [];
  });

function materializeDraw(g: Extract<Gesture, { kind: "draw" }>, prefs: ArrowPrefs): InkShape {
  if (g.drawKind === "stroke") {
    return { id: g.id, seed: g.seed, kind: "stroke", size: g.size, points: g.points };
  }
  const bindings = {
    ...(g.startHit ? { startBinding: bindingFor(g.startHit) } : {}),
    ...(g.endHit ? { endBinding: bindingFor(g.endHit) } : {}),
  };
  return applyArrowPrefs({ id: g.id, seed: g.seed, kind: g.drawKind, x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, ...(g.fill ? { fillStyle: "hachure" as const } : {}), ...bindings }, prefs);
}

/** Board with one edge's look patched; `null` when the edge is gone or nothing changes. */
function patchEdge(board: Board, id: string, patch: Partial<Pick<Edge, "style" | "routing" | "color" | "bend">>): Board | null {
  const edge = board.edges.find((e) => e.id === id);
  if (!edge) return null;
  const next = Object.fromEntries(Object.entries({ ...edge, ...patch }).filter(([, v]) => v !== undefined)) as unknown as Edge;
  if (JSON.stringify(next) === JSON.stringify(edge)) return null;
  return { ...board, edges: board.edges.map((e) => (e.id === id ? next : e)) };
}

/** Auto-grows the textarea to its content in both directions. */
function growTextarea(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.width = "auto";
  el.style.height = `${el.scrollHeight}px`;
  el.style.width = `${el.scrollWidth + 2}px`;
}

/**
 * Canvas text input. Enter or ⌘Enter commits, Shift+Enter adds a line, Escape cancels. The press that
 * opened it is still in flight when it mounts, so a two-frame guard re-focuses on any blur that lands
 * before then: pointerup never closes a fresh draft.
 */
function TextDraftInput({ at, z, onDone }: { at: TextDraft; z: number; onDone: (text: string | null) => void }): ReactElement {
  const ref = useRef<HTMLTextAreaElement>(null);
  const readyRef = useRef(false);
  const doneRef = useRef(false);
  const finish = (text: string | null): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(text);
  };
  useLayoutEffect(() => {
    if (ref.current) growTextarea(ref.current);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        readyRef.current = true;
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);
  return (
    <textarea
      ref={ref}
      className="ink-text-draft"
      data-font={at.fontFamily ?? "excalidraw"}
      style={{ transform: `translate3d(${at.x}px, ${at.y}px, 0)`, fontSize: at.size ?? clampTextSize(TEXT_PX / z), "--z": z } as CSSProperties}
      defaultValue={at.text ?? ""}
      placeholder="Type…"
      rows={1}
      spellCheck={false}
      aria-label="Canvas text"
      onPointerDown={(e) => e.stopPropagation()}
      onInput={(e) => growTextarea(e.currentTarget)}
      onBlur={(e) => {
        const el = e.currentTarget;
        if (readyRef.current) return finish(el.value);
        requestAnimationFrame(() => el.focus({ preventScroll: true }));
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        } else if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          finish(e.currentTarget.value);
        }
      }}
    />
  );
}

/** Snap-target keys of everything a drag carries: cards, ink shapes, and an optional grouping frame. */
function carriedKeys(cardIds: Iterable<string>, inkIds: Iterable<string>, frameId?: string): Set<string> {
  const keys = new Set([...[...cardIds].map((id) => targetKey("card", id)), ...[...inkIds].map((id) => targetKey("shape", id))]);
  if (frameId) keys.add(targetKey("frame", frameId));
  return keys;
}

/** A follow plan when the drag carries a bound arrow's target (or moves a lone line), else null: zero setDraft renders. */
function planFollow(
  world: HTMLElement | null,
  base: Board,
  carried: ReadonlySet<string>,
  skip: ReadonlySet<string>,
  lone: string | null,
): FollowPlan | null {
  const followerIds = new Set(boundFollowers(base.ink, carried, skip));
  const loneLine = lone === null ? null : (base.ink.find((sh) => sh.id === lone && isLineInk(sh)) as LineInk | undefined) ?? null;
  if (loneLine === null && followerIds.size === 0) return null;
  const followers = base.ink.filter((sh): sh is LineInk => followerIds.has(sh.id) && isLineInk(sh));
  const hiddenIds = new Set(followerIds);
  if (loneLine) hiddenIds.add(loneLine.id);
  const hiddenEls: SVGElement[] = [];
  if (world) {
    for (const id of hiddenIds) {
      const el = world.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`);
      if (el) hiddenEls.push(el);
    }
  }
  const pinnedNotes: PinnedShapeNote[] = [];
  for (const m of base.marks) {
    if (!m.note || m.status === "resolved") continue;
    const ref = markRef(m);
    if (!ref || ref.kind !== "shape" || !hiddenIds.has(ref.id)) continue;
    pinnedNotes.push({
      shapeId: ref.id,
      mark: m,
      el: world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(m.id)}"]`) ?? null,
      leaderEl: world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(m.id)}"]`) ?? null,
    });
  }
  return { targetIndex: createSnapTargetIndex(snapTargets(base)), carried, followers, loneLine, hiddenEls, pinnedNotes };
}

const lineIdsIn = (ink: readonly InkShape[], ids: ReadonlySet<string>): Set<string> => new Set(ink.filter((s) => ids.has(s.id) && isLineInk(s)).map((s) => s.id));

interface AppProps {
  /** Fixed for the life of this instance; switching boards remounts the whole canvas. */
  readonly boardId: string;
  /** Whether the left workspace rail is currently open, so camera framing stays clear of it. */
  readonly sidebarOpen?: boolean;
  /** Workspace-wide palette synced from `GET /v1/workspace` (cross-board live updates). */
  readonly workspacePalette?: Palette | null;
  /** Keeps the workspace shell in sync immediately when the local human picks a palette. */
  readonly onPaletteChange?: (palette: Palette) => void;
  /** A `workspace.updated` event arrived on this board's stream. */
  readonly onWorkspaceChange?: (activity: BoardActivity | null) => void;
  /** The board turned out read-only (public-read visitor or read-only embed). */
  readonly onReadonlyChange?: (readonly: boolean) => void;
  /** The workspace's one toast stack, shared with the sidebar so toasts queue instead of overlapping. */
  readonly toasts: ToastStore;
  /** Absent for read-only viewers, who have no sidebar. */
  readonly nav?: WorkspaceNav;
}

const SIDEBAR_INSET_PX = 260;
const ACTIVITY_INSET_PX = 320;
const HOVER_INTENT_MS = 180;
const TIDY_SPRING_MS = 420;
export function App({ boardId, sidebarOpen = false, workspacePalette, onPaletteChange, onWorkspaceChange, onReadonlyChange, toasts, nav }: AppProps): ReactElement {
  const rootRef = useRef<HTMLDivElement>(null);
  const rootRectRef = useRef<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const worldRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<MinimapHandle>(null);
  const activeInkRef = useRef<ActiveInkOverlayHandle>(null);
  const selectionRef = useRef<SelectionOverlayHandle>(null);
  const laserRef = useRef<LaserOverlayHandle>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const zoomTextRef = useRef<HTMLButtonElement>(null);
  const rigRef = useRef<RiggingBoxHandle>(null);

  const [viewport, setViewport] = useState<Viewport>(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [camera, setCameraState] = useState<Camera>(IDENTITY);
  const cameraRef = useRef<Camera>(IDENTITY);
  const cameraSettleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The saved camera is only overwritten once the board has loaded and restored (or fit) it. */
  const cameraRestoredRef = useRef(false);

  const [tool, setToolState] = useState<Tool>("select");
  const [instantUi, setInstantUi] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [engaged, setEngaged] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  /** The card Deep Dive was opened on; `diveId` below is this while that card is still on the board. */
  const [diveTarget, setDiveId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [focusMark, setFocusMark] = useState<string | null>(null);
  /** Stable `noteKey` of the sticky note whose text has the caret, so it can be recolored without ending the edit. */
  const [editingNote, setEditingNote] = useState<string | null>(null);
  /** Stable `noteKey`s of the selected sticky notes, so the selection survives each note's local → server id swap. */
  const [selectedNotes, setSelectedNotes] = useState<ReadonlySet<string>>(NO_NOTES);
  const selectAllRef = useRef<SelectAllSnapshot | null>(null);
  const [toolLocked, setToolLocked] = useState(false);
  const [inkSelection, setInkSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedFrame, setSelectedFrame] = useState<string | null>(null);
  const [editingFrame, setEditingFrame] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [popover, setPopover] = useState<Popover | null>(null);
  const [overlay, setOverlay] = useState<"palette" | "shortcuts" | null>(null);
  const activityOpen = drawer === "activity";
  const timelineOpen = drawer === "timeline";
  const searchOpen = popover === "search";
  const menuOpen = popover === "overflow";
  const dialog = popover === "search" || popover === "overflow" ? null : popover;
  /** The dock is wider than the gap between the side controls: they move up a row (`data-stacked`). */
  const [stacked, setStacked] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [hoverCardId, setHoverCardId] = useState<string | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverPendingRef = useRef<string | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  /** Every DOM write a drag makes, rewound when it ends so React's next render (or nothing, on cancel) owns the DOM. */
  const [journal] = useState(createDomJournal);
  /** Escape's way into the pointer-gesture code: aborts the active gesture, false when there is none. */
  const abortGestureRef = useRef<() => boolean>(() => false);
  /** Pointer the active gesture captured on the canvas root; Escape releases it. */
  const capturedPointerRef = useRef<number | null>(null);
  /** Zoom as painted this frame, for screen-constant selection chrome. */
  const [liveZoom] = useState(() => createLiveZoom(IDENTITY.z));
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  /** Last-picked arrow style and routing; new free arrows and card connections inherit them. */
  const [initialArrowPrefs] = useState(loadArrowPrefs);
  const arrowPrefsRef = useRef<ArrowPrefs>(initialArrowPrefs);
  const rememberArrow = useCallback((patch: ArrowPrefs) => {
    arrowPrefsRef.current = { ...arrowPrefsRef.current, ...patch };
    saveArrowPrefs(arrowPrefsRef.current);
  }, []);
  /** Paper tone new sticky notes start with (`desk.note.tone`); picked in the Note tool's sub-bar or a selected note's toolbar. */
  const [noteTone, setNoteTone] = useState<MarkTone>(loadNoteTone);
  const noteToneRef = useRef(noteTone);
  const rememberNoteTone = useCallback((tone: MarkTone) => {
    noteToneRef.current = tone;
    setNoteTone(tone);
    saveNoteTone(tone);
  }, []);
  const [rigActive, setRigActive] = useState<RigHandle | null>(null);
  /** Magnetic snap preview: targets and ports a line / arrow end is about to glue to. */
  const [snapHits, setSnapHits] = useState<readonly SnapHit[]>(NO_HITS);
  const snapKeyRef = useRef("");
  const showSnap = useCallback((hits: readonly SnapHit[]) => {
    const key = hitsKey(hits);
    if (key === snapKeyRef.current) return;
    snapKeyRef.current = key;
    setSnapHits(hits.length === 0 ? NO_HITS : hits);
  }, []);
  /** Mid-gesture or camera in motion: the selection toolbar fades out until release. */
  const [interacting, setInteracting] = useState(false);
  const interactRef = useRef({ gesture: false, camera: false });
  const syncInteracting = useCallback(() => {
    const on = interactRef.current.gesture || interactRef.current.camera;
    setInteracting((prev) => (prev === on ? prev : on));
  }, []);

  const setToolFromPointer = useCallback((next: Tool) => {
    setInstantUi(false);
    setToolState(next);
  }, []);

  const setToolFromKeyboard = useCallback((next: Tool) => {
    setInstantUi(true);
    setToolState(next);
  }, []);

  const setCameraMoving = useCallback(
    (moving: boolean) => {
      if (interactRef.current.camera !== moving) {
        interactRef.current.camera = moving;
        // `will-change` only while the camera moves: at rest the world re-rasterizes, so text stays sharp at any zoom.
        const world = worldRef.current;
        if (world) {
          if (moving) world.dataset.moving = "true";
          else delete world.dataset.moving;
        }
        syncInteracting();
      }
    },
    [syncInteracting],
  );

  const lastWrittenZRef = useRef<number>(IDENTITY.z);
  const lastZoomPctRef = useRef<number>(Math.round(IDENTITY.z * 100));

  const flushCameraDom = useCallback((cam: Camera, commitZoomVar: boolean) => {
    const world = worldRef.current;
    if (world) {
      world.style.transform = cameraTransform(cam);
      const prevZ = lastWrittenZRef.current;
      if ((commitZoomVar && cam.z !== prevZ) || Math.abs(Math.log(Math.max(1e-4, cam.z) / Math.max(1e-4, prevZ))) > 0.18) {
        world.style.setProperty("--z", String(cam.z));
        lastWrittenZRef.current = cam.z;
      }
    }
    liveZoom.set(cam.z);
    minimapRef.current?.syncCamera(cam);
    const zBtn = zoomTextRef.current;
    if (zBtn) {
      const pct = Math.round(cam.z * 100);
      if (pct !== lastZoomPctRef.current) {
        lastZoomPctRef.current = pct;
        zBtn.textContent = `${pct}%`;
      }
    }
  }, [liveZoom]);

  /**
   * Zero-React-re-render camera fast path for pan & zoom:
   * - Continuous gestures write `world.style.transform` only on rAF (deferring `--z` style recalcs to
   *   settle or large zoom steps), then commit React state once after idle so hairline strokes & LOD stay crisp.
   * - Discrete actions (fit, keyboard/button zoom) update DOM and commit immediately.
   */
  const applyCamera = useCallback(
    (raw: Camera, immediateCommit: boolean | "hold") => {
      // A camera at rest sits on the device pixel grid, so text and iframes land crisp instead of half-pixel blurred.
      const next = immediateCommit === true ? snapCameraToDpr(raw, window.devicePixelRatio || 1) : raw;
      cameraRef.current = next;
      flushCameraDom(next, immediateCommit === true);
      if (cameraRestoredRef.current) {
        if (cameraSaveRef.current !== null) clearTimeout(cameraSaveRef.current);
        cameraSaveRef.current = setTimeout(() => {
          cameraSaveRef.current = null;
          saveCamera(cameraRef.current, boardId);
        }, CAMERA_SAVE_MS);
      }
      if (immediateCommit === "hold") {
        // Minimap drag: DOM-only until its pointerup commits.
        if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
        cameraSettleRef.current = null;
        setCameraMoving(true);
        return;
      }
      if (immediateCommit) {
        if (cameraSettleRef.current !== null) {
          clearTimeout(cameraSettleRef.current);
          cameraSettleRef.current = null;
        }
        setCameraMoving(false);
        setCameraState(next);
        return;
      }
      // The screen-space selection toolbar fades until the camera settles instead of trailing a frame behind.
      setCameraMoving(true);
      if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
      cameraSettleRef.current = setTimeout(() => {
        cameraSettleRef.current = null;
        const settled = snapCameraToDpr(cameraRef.current, window.devicePixelRatio || 1);
        cameraRef.current = settled;
        flushCameraDom(settled, true);
        setCameraMoving(false);
        setCameraState(settled);
      }, CAMERA_SETTLE_MS);
    },
    [boardId, flushCameraDom, setCameraMoving],
  );

  useEffect(() => {
    const flushCameraSave = (): void => {
      if (cameraSaveRef.current === null) return;
      clearTimeout(cameraSaveRef.current);
      cameraSaveRef.current = null;
      saveCamera(cameraRef.current, boardId);
    };
    window.addEventListener("pagehide", flushCameraSave);
    return () => {
      window.removeEventListener("pagehide", flushCameraSave);
      flushCameraSave();
      if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
    };
  }, [boardId]);

  // ── unified camera motion: flights, anchored wheel zoom, pan inertia ───
  /**
   * One rAF driver owns every animated camera move, always stepping from the live `cameraRef`: a critically damped
   * flight to a target camera, an anchored wheel zoom, or drag-pan momentum. Starting a new motion retargets it
   * without a jump; any wheel, pinch, or pointer gesture stops it on the spot.
   */
  type CameraMotion =
    | { readonly kind: "glide"; readonly target: Camera; readonly velocity: GlideVelocity; readonly omega: number }
    | { readonly kind: "zoom"; readonly spring: ZoomSpring }
    | { readonly kind: "inertia"; readonly velocity: PanVelocity };
  const motionRef = useRef<CameraMotion | null>(null);
  const motionFrameRef = useRef<number | null>(null);
  const motionLastRef = useRef<number | null>(null);

  const stopCameraMotion = useCallback(() => {
    motionRef.current = null;
    motionLastRef.current = null;
    if (motionFrameRef.current !== null) {
      cancelAnimationFrame(motionFrameRef.current);
      motionFrameRef.current = null;
    }
  }, []);
  useEffect(() => stopCameraMotion, [stopCameraMotion]);

  const stepMotion = useCallback((m: CameraMotion, dtMs: number): { readonly camera: Camera; readonly next: CameraMotion; readonly settled: boolean } => {
    if (m.kind === "zoom") {
      const r = stepZoomSpring(m.spring, dtMs / 1000);
      return { camera: r.camera, next: { kind: "zoom", spring: r.spring }, settled: r.settled };
    }
    if (m.kind === "inertia") {
      const r = stepPanInertia(cameraRef.current, m.velocity, dtMs);
      return { camera: r.camera, next: { kind: "inertia", velocity: r.velocity }, settled: r.settled };
    }
    const vp = { w: rootRectRef.current.width, h: rootRectRef.current.height };
    const r = stepSpringCamera(cameraRef.current, m.velocity, m.target, vp, dtMs / 1000, m.omega);
    return { camera: r.camera, next: { ...m, velocity: r.velocity }, settled: r.settled };
  }, []);

  const runCameraMotion = useCallback(
    (motion: CameraMotion): void => {
      motionRef.current = motion;
      setCameraMoving(true);
      if (motionFrameRef.current !== null) return;
      const tick = (now: number): void => {
        const m = motionRef.current;
        if (!m || gestureRef.current) return stopCameraMotion();
        const dtMs = motionLastRef.current === null ? 1000 / 60 : now - motionLastRef.current;
        motionLastRef.current = now;
        const { camera: next, next: rest, settled } = stepMotion(m, dtMs);
        applyCamera(next, settled ? true : "hold");
        if (settled) return stopCameraMotion();
        motionRef.current = rest;
        motionFrameRef.current = requestAnimationFrame(tick);
      };
      motionFrameRef.current = requestAnimationFrame(tick);
    },
    [applyCamera, setCameraMoving, stepMotion, stopCameraMotion],
  );

  /**
   * Critically damped spring flight in world-center + log-zoom space for Fit, zoom keys and buttons, reveal, card
   * focus, and minimap jumps. A retarget mid-flight keeps the flight's velocity, so rapid presses stay continuous.
   * Under reduced motion it lands in one frame.
   */
  const glideCamera = useCallback(
    (rawTarget: Camera, omega = GLIDE_OMEGA_KEY): void => {
      const target = snapCameraToDpr(rawTarget, window.devicePixelRatio || 1);
      if (prefersReducedMotion()) {
        stopCameraMotion();
        applyCamera(target, true);
        return;
      }
      const prev = motionRef.current;
      runCameraMotion({ kind: "glide", target, velocity: prev?.kind === "glide" ? prev.velocity : ZERO_GLIDE_VELOCITY, omega });
    },
    [applyCamera, runCameraMotion, stopCameraMotion],
  );

  /** Where the camera is headed: an in-flight glide's target, else the live camera. Zoom steps compound from here. */
  const flightBase = useCallback((): Camera => {
    const m = motionRef.current;
    return m?.kind === "glide" ? m.target : cameraRef.current;
  }, []);

  /** A stepped mouse-wheel zoom eases to its goal around the cursor; trackpad pinch and scroll track 1:1. */
  const wheelCamera = useCallback(
    (input: WheelInput, schedule: () => void): void => {
      if ((input.ctrlKey || input.metaKey) && isDiscreteWheel(input) && !prefersReducedMotion()) {
        const m = motionRef.current;
        runCameraMotion({ kind: "zoom", spring: retargetZoomSpring(cameraRef.current, m?.kind === "zoom" ? m.spring : null, { x: input.x, y: input.y }, wheelZoomFactor(input)) });
        return;
      }
      stopCameraMotion();
      cameraRef.current = applyWheel(cameraRef.current, input);
      schedule();
    },
    [runCameraMotion, stopCameraMotion],
  );

  const chromeInsetsRef = useRef<ViewportInsets>({});
  chromeInsetsRef.current = {
    left: sidebarOpen && viewport.w > DRAWER_MAX_PX ? SIDEBAR_INSET_PX : 0,
    right: (activityOpen || timelineOpen) && viewport.w > 760 ? ACTIVITY_INSET_PX : 0,
  };

  const fitTo = useCallback(
    (b: Board) => {
      const bounds = boardBounds(b);
      const r = rootRectRef.current;
      if (bounds && r.width > 0 && r.height > 0) applyCamera(fitBounds(bounds, { w: r.width, h: r.height }, undefined, 1, chromeInsetsRef.current), true);
    },
    [applyCamera],
  );

  const focusHandlerRef = useRef<(target: FocusTarget) => void>(() => undefined);
  const focusCardRef = useRef<(cardId: string) => void>(() => undefined);
  const tidyTreeRef = useRef<() => void>(() => undefined);
  const onFocusEvent = useCallback((target: FocusTarget) => focusHandlerRef.current(target), []);
  /** First load: the browser's last camera when one is saved, else fit the whole board. */
  const restoreCamera = useCallback(
    (b: Board) => {
      const saved = loadSavedCamera(boardId);
      if (saved) applyCamera(saved, true);
      else fitTo(b);
      cameraRestoredRef.current = true;
    },
    [applyCamera, boardId, fitTo],
  );

  const state = useBoardState(boardId, restoreCamera, onFocusEvent, onWorkspaceChange, workspacePalette, onPaletteChange);
  const { board, client } = state;
  const readonlyRef = useRef(state.readonly);
  readonlyRef.current = state.readonly;
  useEffect(() => {
    // Read-only viewers only pan, zoom, and open cards: the Hand tool is the whole toolbox.
    if (state.readonly) setToolState("hand");
    onReadonlyChange?.(state.readonly);
  }, [state.readonly, onReadonlyChange]);
  const [anchorLayouts, setAnchorLayouts] = useState<ReadonlyMap<string, CardAnchorLayout>>(() => new Map());
  const anchorLayoutsRef = useRef<ReadonlyMap<string, CardAnchorLayout>>(anchorLayouts);
  anchorLayoutsRef.current = anchorLayouts;
  const onAnchorLayout = useCallback((cardId: string, layout: CardAnchorLayout) => {
    setAnchorLayouts((prev) => {
      const next = new Map(prev);
      next.set(cardId, layout);
      anchorLayoutsRef.current = next;
      return next;
    });
  }, []);
  const watchedAnchorSigRef = useRef(new Map<string, string>());
  useEffect(() => {
    const prevSigs = watchedAnchorSigRef.current;
    return () => {
      for (const id of prevSigs.keys()) watchCardAnchors(id, []);
      prevSigs.clear();
    };
  }, []);
  useEffect(() => {
    const prevSigs = watchedAnchorSigRef.current;
    const seenCards = new Set<string>();
    for (const card of board.cards) {
      if (!supportsSectionAnchor(card)) continue;
      seenCards.add(card.id);
      const list = watchListForCard(board.ink, card.id);
      const sig = list.map((a) => a.key).join("\x1f");
      if (prevSigs.get(card.id) !== sig) {
        if (sig) prevSigs.set(card.id, sig);
        else prevSigs.delete(card.id);
        watchCardAnchors(card.id, list);
      }
    }
    for (const id of [...prevSigs.keys()]) {
      if (!seenCards.has(id)) {
        prevSigs.delete(id);
        watchCardAnchors(id, []);
      }
    }
  }, [board.cards, board.ink]);
  const fitShapes = state.fitShapes;
  const patchShapeAnchor = state.patchShapeAnchor;
  // Agent-pinned section boxes carry `fitPadding` until this browser measures their element; fit and persist them once.
  useEffect(() => {
    const fitted = fitSectionShapes(board.ink, board.cards, anchorLayouts);
    if (fitted.length > 0) fitShapes(fitted);
  }, [board.ink, board.cards, anchorLayouts, fitShapes]);
  const anchored = useMemo(() => resolveBoardInk(board.ink, board.cards, anchorLayouts, board.frames), [board.ink, board.cards, anchorLayouts, board.frames]);
  const resolvedBoard = useMemo(() => (anchored.ink === board.ink ? board : { ...board, ink: anchored.ink }), [board, anchored.ink]);
  const resolveAndPatchAnchor = useCallback(
    (shape: InkShape, card: Card) => {
      if (!supportsSectionAnchor(card)) return;
      const sample = anchorSamplePoint(shape, card.frame);
      void resolveCardAnchor(card.id, sample).then((res) => {
        if (!res?.selector || !res.rect) return;
        const anchor = buildSectionAnchor(shape, card.frame, {
          selector: res.selector,
          textSnippet: res.textSnippet,
          rect: res.rect,
          scrollTop: res.scrollTop,
        });
        patchShapeAnchor(shape.id, card.id, anchor);
      });
    },
    [patchShapeAnchor],
  );
  const live = useRef({ tool, spaceHeld, selection, engaged, state, viewport, toolLocked, inkSelection, selectedFrame, selectedEdge, selectedNotes, editingNote });
  live.current = { tool, spaceHeld, selection, engaged, state, viewport, toolLocked, inkSelection, selectedFrame, selectedEdge, selectedNotes, editingNote };

  const showToast = useCallback((text: string) => void toasts.show({ text }), [toasts]);
  /** The card-delete Undo toast, while it is offered. */
  const cardToastRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (cardToastRef.current !== null) toasts.dismiss(cardToastRef.current);
    },
    [toasts],
  );

  // A card deleted while its Deep Dive is open (here, or by an agent over live sync) closes the Deep Dive in the same
  // render, so the board's keyboard and focus are never left locked behind a modal that has nothing to show.
  const diveId = liveDiveId(diveTarget, board.cards);
  useEffect(() => {
    if (diveTarget === null || diveId !== null) return;
    setDiveId(null);
    showToast("That card was deleted — Deep Dive closed");
  }, [diveTarget, diveId, showToast]);

  /** Hand the tool back to Select after a one-shot creation unless tool lock (Q) is on; true when it did. */
  const afterCreate = useCallback((): boolean => {
    const { tool: current, toolLocked: locked } = live.current;
    if (locked || !AUTO_SELECT.has(current)) return false;
    setToolFromPointer("select");
    return true;
  }, [setToolFromPointer]);

  const viewportWorld = useCallback((): Bounds => {
    const r = rootRectRef.current;
    return normalizeRect(screenToWorld(cameraRef.current, { x: 0, y: 0 }), screenToWorld(cameraRef.current, { x: r.width, y: r.height }));
  }, []);

  const viewCenter = useCallback((): Point => {
    const v = viewportWorld();
    return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
  }, [viewportWorld]);

  /** The board right after the last card delete, and whether that delete also committed (ink, edges, loosened arrows). */
  const cardDeleteRef = useRef<{ readonly present: Board; readonly committed: boolean } | null>(null);

  /** Undo for a card delete still inside its window (toast button or ⌘Z); false when there is none. */
  const undoCardDelete = useCallback((): boolean => {
    const s = live.current.state;
    const made = cardDeleteRef.current;
    cardDeleteRef.current = null;
    // Nothing else has touched the board since: the same undo also takes back what was deleted alongside the cards.
    const alone = made !== null && made.committed && s.present() === made.present;
    if (!s.restoreCards()) return false;
    if (alone) s.undo();
    if (cardToastRef.current !== null) toasts.dismiss(cardToastRef.current);
    cardToastRef.current = null;
    return true;
  }, [toasts]);

  /**
   * Deletes everything selected at once: ink, frames and edges are undoable (⌘Z); sticky notes resolve on the
   * server (there is no mark delete); cards leave the board at once and can be brought back for `CARD_UNDO_MS`,
   * after which `DELETE /v1/cards/:id` goes out. Right after ⌘A, every frame goes too.
   */
  const deleteSelection = useCallback((): boolean => {
    const { selection: cardIds, selectedFrame: frameId, inkSelection: inkIds, selectedEdge: edge, selectedNotes: noteKeys, state: s } = live.current;
    const present = s.present();
    const all = selectAllRef.current;
    const everything = all !== null && all.cards === cardIds && all.ink === inkIds && all.notes === noteKeys;
    const loneFrame = frameId ? [frameId] : [];
    const frameIds = everything ? present.frames.map((f) => f.id) : loneFrame;
    const noteIds = present.marks.filter((m) => m.status !== "resolved" && noteKeys.has(noteKey(m))).map((m) => m.id);
    let next = resolveNotes(frameIds.reduce((b, id) => deleteFrame(b, id), present), noteKeys);
    if (inkIds.size > 0) next = deleteInk(next, inkIds);
    const cut = edge ? present.edges.find((e) => e.id === edge) : undefined;
    if (cut) next = { ...next, edges: next.edges.filter((e) => e.id !== cut.id) };
    const cards = new Set([...cardIds].filter((id) => present.cards.some((c) => c.id === id)));
    // Arrows glued to a deleted card stay; only their binding goes (frames and shapes unbind on commit).
    const unbound = cards.size > 0 ? resolveBindings({ ...next, cards: next.cards.filter((c) => !cards.has(c.id)) }) : next;
    if (unbound.ink !== next.ink) next = { ...next, ink: unbound.ink };
    if (next === present && cards.size === 0) return false;
    if (next !== present) s.commitBoard(next);
    if (cut) void s.client.patchIncomingEdges(cut.to, next.edges);
    for (const id of noteIds) if (!id.startsWith("local-")) void s.client.resolveMark(id);
    if (cards.size > 0) {
      s.deleteCardsLater(present, cards);
      cardDeleteRef.current = { present: s.present(), committed: next !== present };
      setEngaged((id) => (id !== null && cards.has(id) ? null : id));
      cardToastRef.current = toasts.show({
        text: cards.size === 1 ? "Deleted 1 card" : `Deleted ${cards.size} cards`,
        key: "card-delete",
        ms: CARD_UNDO_MS,
        action: { label: "Undo", run: undoCardDelete },
        onExpire: s.flushCardDeletes,
      });
    }
    selectAllRef.current = null;
    setSelection(new Set());
    setSelectedNotes(NO_NOTES);
    setSelectedFrame(null);
    setInkSelection(new Set());
    setSelectedEdge(null);
    return true;
  }, [toasts, undoCardDelete]);

  /** Applies a rig transform to the present board over the current selection and commits it. */
  const commitRig = useCallback((fn: (b: Board, cardIds: ReadonlySet<string>, inkIds: ReadonlySet<string>) => Board) => {
    const { selection: cardIds, inkSelection: inkIds, state: s } = live.current;
    const present = s.present();
    const next = fn(present, cardIds, inkIds);
    if (next !== present) s.commitBoard(next);
  }, []);

  const onStyle = useCallback(
    (patch: RigStylePatch) => commitRig((b, _c, inkIds) => ({ ...b, ink: b.ink.map((sh) => (inkIds.has(sh.id) ? restyleShape(sh, patch) : sh)) })),
    [commitRig],
  );
  const onAlign = useCallback((mode: AlignMode) => commitRig((b, c, i) => withRig(b, alignSelection(b.cards, b.ink, c, i, mode))), [commitRig]);
  const onDistribute = useCallback((axis: DistributeAxis) => commitRig((b, c, i) => withRig(b, distributeSelection(b.cards, b.ink, c, i, axis))), [commitRig]);
  const onReorder = useCallback(
    (dir: ReorderDirection) =>
      commitRig((b, _c, i) => {
        const ink = reorderInkShapes(b.ink, i, dir);
        return ink === b.ink ? b : { ...b, ink };
      }),
    [commitRig],
  );
  const onRouting = useCallback(
    (routing: LineRouting) => {
      rememberArrow({ routing });
      commitRig((b, _c, i) => ({ ...b, ink: b.ink.map((sh) => (i.has(sh.id) && isLineShape(sh) ? setLineRouting(sh, routing) : sh)) }));
    },
    [commitRig, rememberArrow],
  );
  const onArrowStyle = useCallback(
    (strokeStyle: ArrowStyle) => {
      rememberArrow({ style: strokeStyle });
      commitRig((b, _c, i) => ({ ...b, ink: b.ink.map((sh) => (i.has(sh.id) && isLineShape(sh) ? { ...sh, strokeStyle } : sh)) }));
    },
    [commitRig, rememberArrow],
  );
  /** Commits a board where edge `id` changed and persists the inbound edges of its target card (the server's edge key). */
  const commitEdge = useCallback((next: Board, id: string) => {
    const s = live.current.state;
    s.commitBoard(next);
    const edge = next.edges.find((e) => e.id === id);
    if (edge) void s.client.patchIncomingEdges(edge.to, next.edges);
  }, []);
  /** Restyles the selected card-bound edge; a routing switch drops any manual bend back to the auto shape. */
  const onEdgeLook = useCallback(
    (patch: Partial<Pick<Edge, "style" | "routing" | "color">>) => {
      const { selectedEdge: id, state: s } = live.current;
      if (!id) return;
      rememberArrow(edgeLookFromPrefs(patch));
      const next = patchEdge(s.present(), id, patch.routing ? { ...patch, bend: undefined } : patch);
      if (next) commitEdge(next, id);
    },
    [commitEdge, rememberArrow],
  );
  /** Arrow-key nudge: one undoable commit per press, painted instantly (keyboard-driven moves never animate). */
  const nudge = useCallback((dx: number, dy: number) => commitRig((b, c, i) => withRig(b, nudgeSelection(b.cards, b.ink, c, i, dx, dy))), [commitRig]);

  const duplicateSelection = useCallback((): boolean => {
    const { inkSelection: inkIds, state: s } = live.current;
    if (inkIds.size === 0) return false;
    const present = s.present();
    const out = duplicateInkShapes(present.ink, inkIds, 16, () => newId("ink"), newSeed);
    if (out.newIds.length === 0) return false;
    s.commitBoard({ ...present, ink: out.shapes });
    setSelection(new Set());
    setInkSelection(new Set(out.newIds));
    return true;
  }, []);

  const selectAll = useCallback(() => {
    const present = live.current.state.present();
    const all: SelectAllSnapshot = {
      cards: new Set(present.cards.map((c) => c.id)),
      ink: new Set(visibleInk(present).map((sh) => sh.id)),
      notes: new Set(openNoteBoxes(present.marks, targetLookup(present)).map((n) => n.key)),
    };
    selectAllRef.current = all;
    setSelection(all.cards);
    setInkSelection(all.ink);
    setSelectedNotes(all.notes);
    setSelectedFrame(null);
    setSelectedEdge(null);
  }, []);

  const openImagePicker = useCallback(() => imageInputRef.current?.click(), []);

  const minimapWheelRef = useRef<(e: WheelEvent) => void>(() => undefined);
  const onMinimapWheel = useCallback((e: WheelEvent) => minimapWheelRef.current(e), []);

  // ── viewport, wheel, keyboard ─────────────────────────────────────────────
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const syncRect = (): void => {
      const r = root.getBoundingClientRect();
      rootRectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
    };
    syncRect();
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      syncRect();
      setViewport({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(root);
    let wheelLock: WheelLockState = { target: null, at: 0 };
    // Each event folds into `cameraRef` right away; the DOM write, minimap sync and settle timer run once per frame.
    const wheelFrame = createFrameBatch(ANIMATION_FRAMES, () => applyCamera(cameraRef.current, false));
    /** Safari trackpad pinch (`gesture*` events): the camera and anchor at `gesturestart`. */
    let safariPinch: { readonly start: Camera; readonly anchor: Point } | null = null;
    const local = (clientX: number, clientY: number): Point => ({ x: clientX - rootRectRef.current.left, y: clientY - rootRectRef.current.top });
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const zooming = e.ctrlKey || e.metaKey;
      // Safari may echo its pinch as ctrl-wheel; the gesture events already drive it.
      if (zooming && safariPinch) return;
      const z = cameraRef.current.z;
      if (!zooming && z >= LOD_ZOOM) {
        const cardEl = e.target instanceof Element ? e.target.closest<HTMLElement>(".card[data-card-id]") : null;
        const cardId = cardEl?.dataset.cardId ?? null;
        const reader = cardEl?.querySelector<HTMLElement>(".card-body.x-post, .trace-card__scroll") ?? null;
        const room = reader ? { top: reader.scrollTop, max: reader.scrollHeight - reader.clientHeight } : cardId === null ? undefined : cardScrollState(cardId);
        const scrollable = room !== undefined && hasScrollRoom(room.top, room.max, e.deltaY);
        const vertical = Math.abs(e.deltaY) >= Math.abs(e.deltaX);
        const decision = resolveWheelTarget(wheelLock, e.timeStamp, { cardId, scrollable, vertical });
        wheelLock = decision.next;
        if (decision.target !== "canvas") {
          if (e.deltaY !== 0) {
            const r = rootRectRef.current;
            const dyPx = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * r.height : e.deltaY;
            const dy = dyPx / z;
            if (reader) reader.scrollTop = Math.max(0, Math.min(reader.scrollHeight - reader.clientHeight, reader.scrollTop + dy));
            else scrollCard(decision.target, dy);
          }
          return;
        }
      }
      const at = local(e.clientX, e.clientY);
      wheelCamera({ deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, ...at }, wheelFrame.schedule);
    };
    const onGesture = (phase: "start" | "change" | "end", scale: number, at: Point): void => {
      if (phase === "start") {
        stopCameraMotion();
        safariPinch = { start: cameraRef.current, anchor: at };
        return;
      }
      if (!safariPinch) return;
      cameraRef.current = gestureCamera(safariPinch.start, safariPinch.anchor, scale);
      if (phase === "end") {
        safariPinch = null;
        wheelFrame.cancel();
        applyCamera(cameraRef.current, true);
      } else wheelFrame.schedule();
    };
    type SafariGestureEvent = UIEvent & { readonly scale: number; readonly clientX: number; readonly clientY: number };
    const gestureListener = (phase: "start" | "change" | "end") => (e: Event): void => {
      e.preventDefault();
      const g = e as SafariGestureEvent;
      onGesture(phase, g.scale, local(g.clientX, g.clientY));
    };
    const gestureListeners = (["start", "change", "end"] as const).map((phase) => [`gesture${phase}`, gestureListener(phase)] as const);
    // An engaged card's bridge forwards the wheel ticks, Safari pinches, and canvas shortcuts its document did not use.
    const onFrameMessage = (e: MessageEvent): void => {
      const msg = parseBridgeMessage(e.data);
      if (msg?.kind !== "wheel" && msg?.kind !== "gesture" && msg?.kind !== "key") return;
      const firstCard = live.current.state.present().cards[0];
      const expectedOrigin = firstCard ? cardSandboxOrigin(firstCard) : sandboxOrigin();
      const frame = findTrustedSourceFrame(e, root.querySelectorAll("iframe"), expectedOrigin);
      if (!frame) return;
      if (msg.kind === "key") {
        const { phase, key, code, metaKey, ctrlKey, shiftKey, altKey } = msg;
        window.dispatchEvent(new KeyboardEvent(phase === "down" ? "keydown" : "keyup", { key, code, metaKey, ctrlKey, shiftKey, altKey, cancelable: true }));
        return;
      }
      const host = frameToHostPoint(frame.getBoundingClientRect(), { w: frame.clientWidth, h: frame.clientHeight }, { x: msg.clientX, y: msg.clientY });
      const at = local(host.x, host.y);
      if (msg.kind === "gesture") return onGesture(msg.phase, msg.scale, at);
      if ((msg.ctrlKey || msg.metaKey) && safariPinch) return;
      wheelCamera({ deltaX: msg.deltaX, deltaY: msg.deltaY, deltaMode: msg.deltaMode, ctrlKey: msg.ctrlKey, metaKey: msg.metaKey, ...at }, wheelFrame.schedule);
    };
    // Over the minimap every wheel zooms the canvas about its center.
    minimapWheelRef.current = (e) => {
      const r = rootRectRef.current;
      wheelCamera({ deltaX: 0, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: true, metaKey: false, x: r.width / 2, y: r.height / 2 }, wheelFrame.schedule);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    for (const [type, fn] of gestureListeners) root.addEventListener(type, fn, { passive: false });
    window.addEventListener("message", onFrameMessage);
    window.addEventListener("resize", syncRect);
    return () => {
      wheelFrame.cancel();
      ro.disconnect();
      root.removeEventListener("wheel", onWheel);
      for (const [type, fn] of gestureListeners) root.removeEventListener(type, fn);
      window.removeEventListener("message", onFrameMessage);
      window.removeEventListener("resize", syncRect);
    };
  }, [applyCamera, stopCameraMotion, wheelCamera]);

  /** Shift+1: fly to frame the whole board. */
  const fit = useCallback(() => {
    const bounds = boardBounds(live.current.state.present());
    const r = rootRectRef.current;
    if (bounds && r.width > 0 && r.height > 0) glideCamera(fitBounds(bounds, { w: r.width, h: r.height }, undefined, 1, chromeInsetsRef.current));
  }, [glideCamera]);

  /** Tool lock (Q): the armed tool stays armed after each shape. The dock badges it and a toast confirms the change. */
  const setLock = useCallback(
    (on: boolean) => {
      setToolLocked(on);
      toasts.show({ text: on ? "Tool lock on" : "Tool lock off", key: "tool-lock" });
    },
    [toasts],
  );

  useEffect(() => {
    if (diveId) return;
    /** Runs a navigation shortcut; false when it had nothing to act on, so the key falls through. */
    const runNav = (nav: NavShortcut, e: KeyboardEvent): boolean => {
      const { selection: cardIds, inkSelection: inkIds, engaged: engagedId, state: s } = live.current;
      if (nav === "escape") {
        setPopover(null);
        setSearchQuery("");
        setHoverCardId(null);
        setEngaged(null);
        setInspectId(null);
        setSelectedNotes(NO_NOTES);
        setSelection(new Set());
        setInkSelection(new Set());
        setSelectedFrame(null);
        setSelectedEdge(null);
        if (!readonlyRef.current) setToolFromKeyboard("select");
        return true;
      }
      if (nav === "palette") {
        void loadCommandPalette();
        setOverlay((o) => (o === "palette" ? null : "palette"));
      }
      else if (nav === "shortcuts") setOverlay("shortcuts");
      else if (nav === "search") setPopover("search");
      else if (nav === "fit") fit();
      else if (nav === "open") {
        const only = cardIds.size === 1 && inkIds.size === 0 ? [...cardIds][0] : undefined;
        if (only === undefined) return false;
        setDiveId(only);
      } else {
        if (inkIds.size > 0) return false;
        const present = s.present();
        const activeId = engagedId ?? (cardIds.size === 1 ? ([...cardIds][0] ?? null) : null);
        const target = findDirectionalCard(present.cards, present.edges, activeId, nav);
        if (!target) return false;
        focusCardRef.current(target.id);
      }
      e.preventDefault();
      return true;
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      // Escape mid-drag puts everything back where it was and swallows the key (no deselect, no dialog close).
      if (e.key === "Escape" && abortGestureRef.current()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      // ⌘+ / ⌘- / ⌘0 zoom the canvas from anywhere on the board (even mid-typing) instead of the browser page.
      const zoom = zoomShortcut(e);
      if (zoom !== null) {
        e.preventDefault();
        const vp = { w: rootRectRef.current.width, h: rootRectRef.current.height };
        glideCamera(zoom === 0 ? resetZoom(flightBase(), vp) : zoomStep(flightBase(), vp, zoom));
        return;
      }
      const nav = navShortcut(e);
      // ⌘K answers from anywhere on the board, even mid-typing.
      if (nav === "palette") {
        runNav(nav, e);
        return;
      }
      if (isEditableTarget(e.target)) return;
      // Read-only viewers keep every shortcut that only looks around.
      if (readonlyRef.current) {
        if (nav !== null) runNav(nav, e);
        return;
      }
      const h = historyShortcut(e);
      if (h) {
        e.preventDefault();
        setInstantUi(true);
        if (h !== "undo" || !undoCardDelete()) live.current.state[h]();
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        const lower = e.key.toLowerCase();
        if (lower === "a" && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          selectAll();
          return;
        }
        if (lower === "h" && e.shiftKey && !e.altKey) {
          e.preventDefault();
          setDrawer((d) => (d === "activity" ? null : "activity"));
          return;
        }
        if (lower === "d" && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          duplicateSelection();
        }
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }
      if (nav === "fit" || nav === "escape" || nav === "search" || nav === "shortcuts") {
        runNav(nav, e);
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && deleteSelection()) {
        e.preventDefault();
        return;
      }
      const { selection: cardIds, inkSelection: inkIds } = live.current;
      const step = e.shiftKey ? NUDGE_STEP_SHIFT : NUDGE_STEP;
      const arrow = ARROW_KEYS[e.key];
      // Arrow keys nudge selected ink shapes (or Shift+Arrow nudges selected cards/ink).
      if (arrow && !e.altKey && gestureRef.current === null && (inkIds.size > 0 || (e.shiftKey && cardIds.size > 0))) {
        e.preventDefault();
        nudge(arrow.x * step, arrow.y * step);
        return;
      }
      // Card stepping, and Enter to open the selected card.
      if (nav !== null && runNav(nav, e)) return;
      if ((e.key === "[" || e.key === "]") && inkIds.size > 0) {
        e.preventDefault();
        onReorder(e.key === "]" ? "forward" : "backward");
        return;
      }
      if (e.altKey) return;
      if (e.shiftKey) {
        if (e.code === "KeyX") setToolFromKeyboard("autoshape");
        else if (e.code === "KeyL") {
          e.preventDefault();
          tidyTreeRef.current();
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "q") {
        setInstantUi(true);
        setLock(!live.current.toolLocked);
        return;
      }
      if (key === "9") return openImagePicker();
      const next = TOOL_KEYS.get(key);
      if (next) setToolFromKeyboard(next);
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    // A Space released after focus left the window never reaches keyup, so losing focus always ends Space-pan.
    const onBlur = (): void => setSpaceHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [glideCamera, flightBase, deleteSelection, diveId, duplicateSelection, fit, nudge, onReorder, openImagePicker, selectAll, setLock, setToolFromKeyboard, undoCardDelete]);

  const addLocalCard = useCallback((card: Card) => {
    const s = live.current.state;
    const present = s.present();
    s.commitBoard(bringToFront({ ...present, cards: [...present.cards, card] }, new Set([card.id])));
  }, []);

  /** Glides the camera to center `frame` unless it already sits fully in view. */
  const revealFrame = useCallback(
    (frame: Bounds) => {
      const view = viewportWorld();
      const inView = frame.x >= view.x && frame.y >= view.y && frame.x + frame.w <= view.x + view.w && frame.y + frame.h <= view.y + view.h;
      if (inView) return;
      const r = rootRectRef.current;
      const z = cameraRef.current.z;
      glideCamera({ z, x: r.width / 2 - (frame.x + frame.w / 2) * z, y: r.height / 2 - (frame.y + frame.h / 2) * z });
    },
    [glideCamera, viewportWorld],
  );

  /**
   * ⌘V / Embed of an x.com link: an optimistic "Fetching…" card appears at once in the slot the server will
   * use (right of the rightmost card), centered in view, then the hydrated card with its 2× X shot replaces it.
   */
  const ingestXUrl = useCallback(
    (url: string) => {
      const s = live.current.state;
      const parts = xUrlParts(url);
      const cards = s.present().cards.filter((c) => !c.id.startsWith("x-pending-"));
      const right = cards.length === 0 ? null : Math.max(...cards.map((c) => c.frame.x + c.frame.w));
      const frame = right === null ? { x: 60, y: 60, w: X_SLOT.w, h: X_SLOT.h } : { x: right + X_SLOT.gap, y: 40, w: X_SLOT.w, h: X_SLOT.h };
      const id = newId("x-pending");
      const handle = parts?.handle ?? "x";
      const placeholder: Card = {
        id,
        kind: "x-post",
        title: `x.com/${handle}`,
        rev: 0,
        order: 0,
        frame,
        x: { url, author: { name: handle, handle }, text: "", mediaUrls: [], pending: true },
      };
      revealFrame(frame);
      if (!client.online) {
        addLocalCard({ ...placeholder, x: { ...placeholder.x!, pending: false } });
        return;
      }
      s.addTransientCard(placeholder);
      // SSE never echoes this browser's own writes, so merge the hydrated card in directly.
      void client.ingestX(url).then(async (ids) => {
        if (ids) await s.refresh();
        s.deleteCards(new Set([id]));
        if (!ids) showToast("Couldn't fetch that x.com post");
        else if (ids[0]) setSelection(new Set([ids[0]]));
      });
    },
    [addLocalCard, client, revealFrame, showToast],
  );

  // ── insert image (9 / paste / drop) → POST /v1/assets → image card ───────
  const insertImage = useCallback(
    async (file: File, at?: Point) => {
      const [uploaded, size] = await Promise.all([client.uploadAsset(file), imageSize(file)]);
      const url = uploaded ?? (await readDataUrl(file));
      const z = cameraRef.current.z;
      const scale = Math.min(1, IMAGE_MAX_PX / size.w, IMAGE_MAX_PX / size.h) / z;
      const w = size.w * scale;
      const h = size.h * scale;
      const c = at ?? viewCenter();
      const frame = { x: c.x - w / 2, y: c.y - h / 2, w, h };
      const image: ImageContent = { url, alt: file.name || "image", naturalWidth: size.w, naturalHeight: size.h };
      const id = newId("img");
      const title = file.name || "image";
      addLocalCard({ id, kind: "image", title, rev: 1, order: 0, frame, image });
      const zIndex = live.current.state.present().cards.filter((card) => card.id !== id).length;
      if (uploaded && (await client.createCard(id, { kind: "image", title, content: JSON.stringify(image), frame }, zIndex))) await live.current.state.refresh();
    },
    [addLocalCard, client, viewCenter],
  );

  // ── insert video (paste / drop / picker) → POST /v1/assets → html <video> card ──
  const insertVideo = useCallback(
    async (file: File, mimeType: string, at?: Point) => {
      if (!client.online) {
        showToast("Offline — video not uploaded");
        return;
      }
      const uploaded = await client.uploadAsset(file, mimeType);
      if (!uploaded) {
        showToast("Couldn't upload video (MP4/WebM/MOV up to 64 MiB)");
        return;
      }
      const title = (file.name.replace(/\.[^.]+$/, "") || "Video").slice(0, 80);
      const id = newId("vid");
      const content = videoCardHtml(uploaded, title);
      const z = cameraRef.current.z;
      const w = CARD_SIZE_POLICY.html.w / z;
      const h = 380 / z;
      const c = at ?? viewCenter();
      const cards = live.current.state.present().cards;
      let frame: Frame = { x: c.x - w / 2, y: c.y - h / 2, w, h, heightMode: "auto" };
      for (let i = 0; i < 8 && cards.some((other) => intersects(other.frame, frame)); i++) frame = { ...frame, x: frame.x + w + SNIPPET_GAP_PX / z };
      revealFrame(frame);
      const ok = await client.createCard(id, { kind: "html", title, content, frame }, cards.length);
      showToast(ok ? `Added ${title}` : "Video card was rejected");
      if (ok) {
        await live.current.state.refresh();
        setSelection(new Set([id]));
      }
    },
    [client, revealFrame, showToast, viewCenter],
  );

  /**
   * A pasted or dropped text card (HTML / SVG snippet, Markdown, diff) lands in the first free slot right of
   * `at` (view center by default). Offline, only HTML renders locally; Markdown and diffs need the server.
   */
  const placeTextCard = useCallback(
    async (card: { readonly id: string; readonly kind: CardKind; readonly title: string; readonly content: string }, at?: Point) => {
      const z = cameraRef.current.z;
      // Markdown and diffs take their kind width; pasted HTML keeps the snippet width. All three auto-fit height.
      const w = (card.kind === "html" ? SNIPPET_W_PX : CARD_SIZE_POLICY[card.kind].w) / z;
      const h = SNIPPET_H_PX / z;
      const c = at ?? viewCenter();
      const cards = live.current.state.present().cards;
      let frame: Frame = { x: c.x - w / 2, y: c.y - h / 2, w, h, heightMode: "auto" };
      for (let i = 0; i < 8 && cards.some((other) => intersects(other.frame, frame)); i++) frame = { ...frame, x: frame.x + w + SNIPPET_GAP_PX / z };
      revealFrame(frame);
      if (!client.online) {
        if (card.kind === "html") addLocalCard({ id: card.id, kind: "html", title: card.title, rev: 1, order: 0, frame, srcdoc: card.content });
        else showToast("Offline — card not created");
        return;
      }
      const ok = await client.createCard(card.id, { kind: card.kind, title: card.title, content: card.content, frame }, cards.length);
      showToast(ok ? `Pasted ${card.title}` : "Card was rejected");
      if (ok) {
        await live.current.state.refresh();
        setSelection(new Set([card.id]));
      }
    },
    [addLocalCard, client, revealFrame, showToast, viewCenter],
  );

  /** Pasted text with Markdown or diff structure becomes a live `md` / `diff` card titled by its heading or path. */
  const placeDocCard = useCallback(
    (kind: DocKind, content: string, fallbackTitle: string, at?: Point) =>
      placeTextCard({ id: docCardId(kind), kind, title: docTitle(kind, content, fallbackTitle), content }, at),
    [placeTextCard],
  );

  // Global ⌘V: image file → x.com link → HTML/SVG snippet → diff → Markdown.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      if (isEditableTarget(e.target) || readonlyRef.current) return;
      const files = imageFiles(e.clipboardData?.files);
      const videos = videoFiles(e.clipboardData?.files);
      if (files.length > 0 || videos.length > 0) {
        e.preventDefault();
        for (const f of files) void insertImage(f);
        for (const v of videos) void insertVideo(v.file, v.mimeType);
        return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      const xUrl = parseXUrl(text);
      if (xUrl) {
        e.preventDefault();
        ingestXUrl(xUrl);
        return;
      }
      if (looksLikeHtmlSnippet(text)) {
        e.preventDefault();
        const html = text.trim();
        void placeTextCard({ id: snippetId(), kind: "html", title: snippetTitle(html), content: html });
        return;
      }
      const doc = pastedDocKind(text);
      if (doc) {
        e.preventDefault();
        void placeDocCard(doc, text.trim(), doc === "md" ? "Notes" : "Diff");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [ingestXUrl, insertImage, insertVideo, placeDocCard, placeTextCard]);

  /** Persists a card → card lineage edge; the server keys edges by their target card. */
  const connectCards = useCallback(
    (from: string, to: string) => {
      const s = live.current.state;
      const present = s.present();
      if (present.edges.some((e) => e.from === from && e.to === to)) {
        showToast("Already connected");
        return;
      }
      const next = { ...present, edges: [...present.edges, { id: edgeId(from, to), from, to, ...edgeLookFromPrefs(arrowPrefsRef.current) }] };
      s.commitBoard(next);
      void s.client.patchIncomingEdges(to, next.edges);
    },
    [showToast],
  );

  // ── overflow: embed, diagrams, wireframe ─────────────────────────────────
  const embedUrl = useCallback(
    async (raw: string) => {
      const xUrl = parseXUrl(raw);
      if (xUrl) return ingestXUrl(xUrl);
      const url = normalizeEmbedUrl(raw);
      if (!url) return;
      const z = cameraRef.current.z;
      const r = rootRectRef.current;
      const w = Math.min(EMBED_PX.w, r.width * 0.8) / z;
      const h = Math.min(EMBED_PX.h, r.height * 0.7) / z;
      const c = viewCenter();
      // A web embed is a fixed viewport onto another page; its height never follows content.
      const frame: Frame = { x: c.x - w / 2, y: c.y - h / 2, w, h, heightMode: "fixed" };
      revealFrame(frame);
      const title = new URL(url).hostname;
      const html = embedCardHtml(url);
      const id = newId("embed");
      if (!client.online) {
        addLocalCard({ id, kind: "html", title, rev: 1, order: 0, frame, srcdoc: html });
        return;
      }
      const ok = await client.createCard(id, { kind: "html", title, content: html, frame }, live.current.state.present().cards.length);
      showToast(ok ? `Embedded ${title} · double-click to interact` : "Embed was rejected");
      if (ok) {
        await live.current.state.refresh();
        setSelection(new Set([id]));
      }
    },
    [addLocalCard, client, ingestXUrl, revealFrame, showToast, viewCenter],
  );
  const onDialogEmbed = useCallback((raw: string) => void embedUrl(raw), [embedUrl]);

  const placeDiagram = useCallback(
    (graph: DiagramGraph) => {
      void import("./engine/mermaid").then(({ diagramToInk }) => {
        const s = live.current.state;
        const present = s.present();
        const ink = diagramToInk(graph, viewCenter(), { id: () => newId("ink"), seed: newSeed }, 1 / cameraRef.current.z);
        s.commitBoard({ ...present, ink: [...present.ink, ...ink] });
        showToast(`Placed ${graph.nodes.length} nodes · ${graph.edges.length} edges`);
      });
    },
    [showToast, viewCenter],
  );

  const placeMermaidCard = useCallback(
    (source: string) => {
      void import("./engine/mermaid").then(({ mermaidCardMarkdown }) => {
        void placeTextCard({ id: docCardId("md"), kind: "md", title: "Mermaid diagram", content: mermaidCardMarkdown(source) });
      });
    },
    [placeTextCard],
  );

  const sendTextToDiagram = useCallback(
    async (prompt: string) => {
      const id = await client.postRegionMark(regionMark(textToDiagramPrompt(prompt), viewportWorld(), null, []));
      showToast(id ? `Sent diagram request to agent (#${id})` : "Offline — diagram request not sent");
    },
    [client, showToast, viewportWorld],
  );
  const onDialogSend = useCallback((prompt: string) => void sendTextToDiagram(prompt), [sendTextToDiagram]);

  const sendWireframe = useCallback(async () => {
    const { selection: cards, inkSelection: inkIds, selectedFrame: frameId, state: s } = live.current;
    const present = s.present();
    const frame = present.frames.find((f) => f.id === frameId);
    const picked = [...present.cards.filter((c) => cards.has(c.id)).map((c) => c.frame), ...present.ink.filter((i) => inkIds.has(i.id)).map(shapeBounds)];
    const region = frame ?? unionBounds(picked) ?? viewportWorld();
    const ink = inkInRegion(present, region);
    const cardId = cards.size === 1 ? ([...cards][0] ?? null) : null;
    const id = await client.postRegionMark(regionMark(wireframePrompt(region, ink.length), region, cardId, ink));
    showToast(id ? `Sent wireframe to agent (#${id})` : "Offline — wireframe not sent");
  }, [client, showToast, viewportWorld]);

  const onAction = useCallback(
    (action: OverflowAction) => {
      switch (action) {
        case "image":
          return openImagePicker();
        case "embed":
        case "mermaid":
        case "text-to-diagram":
          return setPopover(action);
        case "wireframe":
          return void sendWireframe();
        case "tidy-tree":
          return tidyTreeRef.current();
        default:
          return setToolFromPointer(action);
      }
    },
    [openImagePicker, sendWireframe, setToolFromPointer],
  );

  const toggleLock = useCallback(() => {
    setInstantUi(false);
    setLock(!live.current.toolLocked);
  }, [setLock]);

  const onRenameFrame = useCallback((id: string, name: string) => {
    setEditingFrame(null);
    const s = live.current.state;
    s.commitBoard(renameFrame(s.present(), id, name));
  }, []);

  const onDeleteFrame = useCallback((id: string) => {
    setEditingFrame((cur) => (cur === id ? null : cur));
    setSelectedFrame((cur) => (cur === id ? null : cur));
    const s = live.current.state;
    s.commitBoard(deleteFrame(s.present(), id));
  }, []);

  // ── pointer gestures ──────────────────────────────────────────────────────
  /** Pointer-pan and touch-pinch moves fold into `cameraRef`; the DOM write runs once per frame. */
  const panFrame = useMemo(() => createFrameBatch(ANIMATION_FRAMES, () => applyCamera(cameraRef.current, false)), [applyCamera]);
  useEffect(() => panFrame.cancel, [panFrame]);
  /** Drag pointermoves fold into `pendingMoveRef`; `flushGestureMove` paints the latest once per frame. */
  const pendingMoveRef = useRef<PendingMove | null>(null);
  const flushMoveRef = useRef<() => void>(() => {});
  const [gestureFrame] = useState(() => createFrameBatch(ANIMATION_FRAMES, () => flushMoveRef.current()));
  useEffect(() => gestureFrame.cancel, [gestureFrame]);
  /** Live touch points (screen px) by pointer id, for two-finger pinch. */
  const touchesRef = useRef(new Map<number, Point>());
  const localPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = rootRectRef.current;
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** Ink as the eraser and bucket see it: anchored shapes at their scrolled spot inside the card, hidden ones left out. */
  const drawnInk = (b: Board): InkShape[] => {
    const resolved = resolveBoardInk(b.ink, b.cards, anchorLayoutsRef.current, b.frames);
    return visibleInk({ ...b, ink: resolved.ink }).filter((sh) => !resolved.hiddenIds.has(sh.id));
  };

  const capturePointer = (pointerId: number): void => {
    rootRef.current?.setPointerCapture(pointerId);
    capturedPointerRef.current = pointerId;
  };

  const begin = (g: Gesture | null): void => {
    gestureRef.current = g;
    const active = g !== null && INSTANT_GESTURES.has(g.kind);
    if (interactRef.current.gesture !== active) {
      interactRef.current.gesture = active;
      syncInteracting();
    }
    const root = rootRef.current;
    if (root) {
      delete root.dataset.dragging;
      if (g) root.dataset.gesture = g.kind;
      else delete root.dataset.gesture;
    }
    state.draggingRef.current = g?.kind === "move" ? g.ids : g?.kind === "rig" ? g.cardIds : new Set();
  };

  // Pointer capture retargets click/dblclick to the canvas root, so double-taps are detected here.
  const lastTapRef = useRef<{ id: string; t: number } | null>(null);
  const isDoubleTap = (id: string): boolean => {
    const now = performance.now();
    const last = lastTapRef.current;
    const hit = last !== null && last.id === id && now - last.t < DOUBLE_TAP_MS;
    // A consumed double-tap resets, so a quick third press starts fresh instead of re-triggering.
    lastTapRef.current = hit ? null : { id, t: now };
    return hit;
  };

  /** DOM bindings of every open note pinned to an object `carry` moves (or to an edge whose endpoint card it moves). */
  const noteBindingsFor = (base: Board, carry: DragCarry): DragNoteBinding[] => {
    const world = worldRef.current;
    const targets = targetLookup(base);
    return base.marks.flatMap((m) => {
      const ref = markRef(m);
      const boundsAt = ref && m.note && m.status !== "resolved" ? noteFollower(base, targets, ref, carry) : null;
      if (!boundsAt) return [];
      const el = world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(m.id)}"]`) ?? null;
      const leaderEl = world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(m.id)}"]`) ?? null;
      return [{ mark: m, el, leaderEl, boundsAt }];
    });
  };

  /** Mid-drag fast path: pinned notes and their dashed leaders ride their object without a React render. */
  const flushNoteDom = (notes: readonly DragNoteBinding[], dx: number, dy: number): void => {
    for (const n of notes) {
      if (!n.mark.note) continue;
      const box = n.boundsAt(dx, dy);
      const at = noteAnchor(box, n.mark.note);
      if (n.el) journal.style(n.el, "transform", `translate3d(${at.x}px, ${at.y}px, 0)`);
      if (n.leaderEl) journal.attr(n.leaderEl, "d", leaderPath(box, n.mark.note));
    }
  };

  const createMoveSession = (ids: ReadonlySet<string>, inkIds: ReadonlySet<string> = new Set(), carryRig = false, follow = true): MoveSession | null => {
    const world = worldRef.current;
    if (!world) return null;
    const base = bringToFront(state.present(), ids);
    // A lone line renders through the draft instead of a CSS transform, so its ends can magnet-snap mid-drag.
    const lone = ids.size === 0 && inkIds.size === 1 ? (base.ink.find((sh) => inkIds.has(sh.id) && isLineInk(sh))?.id ?? null) : null;
    const movingFrames: Bounds[] = [];
    const targetFrames: Bounds[] = [];
    const frameMap = new Map<string, Frame>();
    for (const c of base.cards) {
      frameMap.set(c.id, c.frame);
      if (ids.has(c.id)) movingFrames.push(c.frame);
      else targetFrames.push(c.frame);
    }
    for (const f of base.frames) targetFrames.push(f);
    const inkEls: SVGElement[] = [];
    const carriedCards = new Set<string>();
    for (const c of base.cards) {
      if (!ids.has(c.id)) continue;
      const grp = world.querySelector<SVGElement>(`[data-card-ink-group="${CSS.escape(c.id)}"]`);
      if (grp) {
        inkEls.push(grp);
        carriedCards.add(c.id);
      }
    }
    const visualInk = resolveBoardInk(base.ink, base.cards, anchorLayoutsRef.current, base.frames).ink;
    for (const sh of visualInk) {
      if (!inkIds.has(sh.id)) {
        if (isClosedShape(sh) || (sh.kind === "text" && sh.text.trim().length > 0)) targetFrames.push(rotatedShapeBounds(sh));
        continue;
      }
      movingFrames.push(rotatedShapeBounds(sh));
      if (sh.id === lone) continue;
      if (sh.cardId && sh.sectionAnchor && carriedCards.has(sh.cardId)) continue;
      const el = world.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(sh.id)}"]`);
      if (el) inkEls.push(el);
    }
    const baseTargets = targetLookup(base);
    for (const n of openNoteBoxes(base.marks, baseTargets)) targetFrames.push(n.box);
    const movingBounds = unionBounds(movingFrames);
    if (!movingBounds) return null;

    const raisedRanks = stackRanks(base.cards);
    const cardBindings: DragCardBinding[] = [];
    for (const c of base.cards) {
      if (!ids.has(c.id)) continue;
      const el = world.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(c.id)}"]`);
      if (!el) continue;
      const r = raisedRanks.get(c.id);
      if (r !== undefined) journal.style(el, "z-index", String(r));
      journal.style(el, "will-change", "transform");
      cardBindings.push({ id: c.id, el, base: c.frame });
    }

    // A lone line re-renders through the draft, so notes pinned to it follow through React instead.
    const carriedInk = lone === null ? inkIds : new Set([...inkIds].filter((id) => id !== lone));
    const noteBindings = noteBindingsFor(base, { cards: ids, ink: carriedInk, frames: new Set() });

    const edgeBindings: DragEdgeBinding[] = [];
    for (const edge of base.edges) {
      const fromMoved = ids.has(edge.from);
      const toMoved = ids.has(edge.to);
      if (!fromMoved && !toMoved) continue;
      const fromBase = frameMap.get(edge.from);
      const toBase = frameMap.get(edge.to);
      if (!fromBase || !toBase) continue;
      const gEl = world.querySelector<SVGGElement>(`g[data-edge-id="${CSS.escape(edge.id)}"]`);
      if (!gEl) continue;
      edgeBindings.push({
        edge,
        fromMoved,
        toMoved,
        fromBase,
        toBase,
        shaftEl: gEl.querySelector<SVGPathElement>("path[data-edge-shaft]"),
        arrowEl: gEl.querySelector<SVGPathElement>("path[data-edge-arrow]"),
        midEl: gEl.querySelector<SVGCircleElement>("circle[data-edge-mid]"),
      });
    }

    return {
      base,
      movingBounds,
      snapIndex: createSnapIndex(targetFrames),
      cards: cardBindings,
      notes: noteBindings,
      edges: edgeBindings,
      ink: inkEls,
      carryRig,
      follow: follow ? planFollow(world, base, carriedKeys(ids, inkIds), lone === null ? inkIds : new Set(), lone) : null,
    };
  };

  /** Imperative preview of bound arrows following a drag (and of a lone line's magnet-snapped ends): 0 setDraft renders. */
  const previewFollow = (plan: FollowPlan, dx: number, dy: number): void => {
    for (let i = 0; i < plan.hiddenEls.length; i++) journal.style(plan.hiddenEls[i]!, "display", "none");
    const preview: InkShape[] =
      plan.followers.length > 0 ? followLinesShifted(plan.followers, plan.targetIndex.byKey, plan.carried, dx, dy) : [];
    if (plan.loneLine) {
      const snapped = snapLineEnds(translateShape(plan.loneLine, dx, dy), plan.targetIndex, SNAP_RADIUS_PX / cameraRef.current.z, plan.carried);
      preview.push(snapped.line);
      showSnap(snapped.hits);
    }
    activeInkRef.current?.setPreviewShapes(preview);
    if (plan.pinnedNotes.length > 0) {
      const byId = new Map(preview.map((s) => [s.id, s]));
      for (const n of plan.pinnedNotes) {
        if (!n.mark.note) continue;
        const sh = byId.get(n.shapeId);
        if (!sh) continue;
        const box = shapeBounds(sh);
        const at = noteAnchor(box, n.mark.note);
        if (n.el) journal.style(n.el, "transform", `translate3d(${at.x}px, ${at.y}px, 0)`);
        if (n.leaderEl) journal.attr(n.leaderEl, "d", leaderPath(box, n.mark.note));
      }
    }
  };

  const flushDragDom = (session: MoveSession, dx: number, dy: number, guides: readonly Guide[]): void => {
    const z = cameraRef.current.z;

    for (let i = 0; i < session.cards.length; i++) {
      const c = session.cards[i];
      if (c) journal.style(c.el, "transform", `translate3d(${c.base.x + dx}px, ${c.base.y + dy}px, 0)`);
    }
    flushNoteDom(session.notes, dx, dy);
    if (session.edges.length > 0) {
      const headSize = 7 / z;
      for (let i = 0; i < session.edges.length; i++) {
        const e = session.edges[i];
        if (!e) continue;
        const a: Frame = e.fromMoved ? { x: e.fromBase.x + dx, y: e.fromBase.y + dy, w: e.fromBase.w, h: e.fromBase.h } : e.fromBase;
        const b: Frame = e.toMoved ? { x: e.toBase.x + dx, y: e.toBase.y + dy, w: e.toBase.w, h: e.toBase.h } : e.toBase;
        const paths = edgePaths(a, b, e.edge, headSize);
        if (e.shaftEl) journal.attr(e.shaftEl, "d", paths.shaft);
        if (e.arrowEl) journal.attr(e.arrowEl, "d", paths.head);
        if (e.midEl) {
          journal.attr(e.midEl, "cx", String(paths.mid.x));
          journal.attr(e.midEl, "cy", String(paths.mid.y));
        }
      }
    }
    const shift = `translate(${dx}px, ${dy}px)`;
    for (let i = 0; i < session.ink.length; i++) journal.style(session.ink[i]!, "transform", shift);
    if (session.carryRig) rigRef.current?.setDragOffset(dx, dy, true);
    selectionRef.current?.setGuides(guides);
    if (session.follow) previewFollow(session.follow, dx, dy);
  };

  const endMoveDom = (session: MoveSession | null): void => {
    journal.rewind();
    activeInkRef.current?.setPreviewShapes(null);
    if (session?.carryRig) rigRef.current?.setDragOffset(0, 0, false);
  };

  /** Drags that only count once they move past the slop mark the gesture as interacting on that first move. */
  const markDragging = (): void => {
    if (rootRef.current) rootRef.current.dataset.dragging = "";
    if (interactRef.current.gesture) return;
    interactRef.current.gesture = true;
    syncInteracting();
  };

  /** Frame drag: frame, grouped cards and grouped ink move by DOM transform only; one commit on pointerup. */
  const dragFrame = (g: Extract<Gesture, { kind: "frame-move" }>, world: Point): void => {
    const dx = world.x - g.origin.x;
    const dy = world.y - g.origin.y;
    if (!g.moved && Math.hypot(dx, dy) * cameraRef.current.z < DRAG_SLOP_PX) return;
    if (!g.moved) {
      g.moved = true;
      markDragging();
      const inside = frameContents(g.base, g.frameBase);
      const ids = new Set(inside.cards);
      const worldEl = worldRef.current;
      g.session = ids.size > 0 ? createMoveSession(ids, new Set(), false, false) : null;
      g.follow = planFollow(worldEl, g.session?.base ?? g.base, carriedKeys(ids, inside.ink, g.id), new Set(inside.ink), null);
      g.frameEl = worldEl?.querySelector<HTMLElement>(`.canvas-frame[data-frame-id="${CSS.escape(g.id)}"]`) ?? null;
      // Card-anchored ink already rides its card's group transform; translating it again would double the move.
      const inkEls = inside.ink.flatMap((id) => {
        const el = worldEl?.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`);
        return el ? [el] : [];
      });
      g.inkEls = withoutCarried(inkEls, g.session?.ink ?? []);
      g.notes = noteBindingsFor(g.session?.base ?? g.base, { cards: new Set(), ink: new Set(inside.ink), frames: new Set([g.id]) });
      state.draggingRef.current = ids;
    }
    g.dx = dx;
    g.dy = dy;
    flushNoteDom(g.notes, dx, dy);
    if (g.frameEl) journal.style(g.frameEl, "transform", `translate3d(${g.frameBase.x + dx}px, ${g.frameBase.y + dy}px, 0)`);
    for (const el of g.inkEls) journal.style(el, "transform", `translate(${dx}px, ${dy}px)`);
    if (g.session) flushDragDom(g.session, dx, dy, []);
    if (g.follow) previewFollow(g.follow, dx, dy);
  };

  const startFrameDrag = (e: ReactPointerEvent, id: string, world: Point): void => {
    const present = state.present();
    const frame = present.frames.find((f) => f.id === id);
    if (!frame) return;
    if (isDoubleTap(`frame:${id}`)) {
      // Like the text tool: keep the browser's mousedown focus change from blurring the fresh title input.
      e.preventDefault();
      setEditingFrame(id);
      return;
    }
    setSelectedFrame(id);
    setSelectedEdge(null);
    setSelectedNotes(NO_NOTES);
    if (selection.size > 0) setSelection(new Set());
    if (inkSelection.size > 0) setInkSelection(new Set());
    begin({ kind: "frame-move", id, origin: world, base: present, frameBase: frame, moved: false, dx: 0, dy: 0, session: null, frameEl: null, inkEls: [], notes: [], follow: null });
  };

  const beginMove = (ids: ReadonlySet<string>, inkIds: ReadonlySet<string>, origin: Point): void =>
    begin({ kind: "move", ids, inkIds, origin, moved: false, session: null, lastDx: 0, lastDy: 0, lastGuides: [] });

  /** Selected edge's midpoint handle: drag bends it via DOM journal, double-click clears the bend back to the auto shape. */
  const startEdgeBend = (id: string): void => {
    if (isDoubleTap(`edge-mid:${id}`)) {
      setEdgeBend(id, undefined);
      return;
    }
    const base = state.present();
    const edge = base.edges.find((x) => x.id === id);
    const from = edge && frames.get(edge.from);
    const to = edge && frames.get(edge.to);
    if (!edge || !from || !to) return;
    const gEl = worldRef.current?.querySelector<SVGGElement>(`g[data-edge-id="${CSS.escape(id)}"]`) ?? null;
    begin({
      kind: "edge-bend",
      id,
      base,
      edge,
      from,
      to,
      shaftEl: gEl?.querySelector<SVGPathElement>("path[data-edge-shaft]") ?? null,
      arrowEl: gEl?.querySelector<SVGPathElement>("path[data-edge-arrow]") ?? null,
      midEl: gEl?.querySelector<SVGCircleElement>("circle[data-edge-mid]") ?? null,
      result: null,
    });
  };

  const setEdgeBend = (id: string, bend: Point | undefined): void => {
    const next = patchEdge(state.present(), id, { bend });
    if (next) commitEdge(next, id);
  };

  const dragEdgeBend = (g: Extract<Gesture, { kind: "edge-bend" }>, world: Point): void => {
    const bend = edgeBendAt(g.from, g.to, world);
    // A straight edge has no curve to bend, so grabbing its midpoint turns it into a bent curve.
    const patch = g.edge.routing === "straight" ? { bend, routing: "curved" as const } : { bend };
    const next = patchEdge(g.base, g.id, patch);
    if (!next) return;
    markDragging();
    g.result = next;
    const paths = edgePaths(g.from, g.to, { ...g.edge, ...patch }, 7 / cameraRef.current.z);
    if (g.shaftEl) journal.attr(g.shaftEl, "d", paths.shaft);
    if (g.arrowEl) journal.attr(g.arrowEl, "d", paths.head);
    if (g.midEl) {
      journal.attr(g.midEl, "cx", String(paths.mid.x));
      journal.attr(g.midEl, "cy", String(paths.mid.y));
    }
  };

  const finishEdgeBend = (g: Extract<Gesture, { kind: "edge-bend" }>): void => {
    journal.rewind();
    if (!g.result) return;
    commitEdge(g.result, g.id);
  };

  const startSelect = (e: ReactPointerEvent, world: Point): void => {
    const target = e.target instanceof Element ? e.target : null;
    const midId = target?.closest("[data-edge-mid]")?.getAttribute("data-edge-mid");
    if (midId) return startEdgeBend(midId);
    const frameId = target?.closest<HTMLElement>("[data-frame-label]")?.dataset.frameLabel;
    if (frameId) return startFrameDrag(e, frameId, world);
    if (selectedFrame !== null) setSelectedFrame(null);
    const z = cameraRef.current.z;
    const hitPool = visibleInk(resolvedBoard).filter((sh) => !anchored.hiddenIds.has(sh.id));
    const ink = findTopInkAt(hitPool, world, INK_HIT_PX / z);
    if (ink?.kind === "text" && !e.shiftKey && isDoubleTap(`text:${ink.id}`)) {
      // Double-click a text shape: edit it in place (one undoable commit on close).
      e.preventDefault();
      setInkSelection(new Set([ink.id]));
      setTextDraft({ key: newId("text"), x: ink.x, y: ink.y - ink.size, editId: ink.id, text: ink.text, size: ink.size, ...(ink.fontFamily ? { fontFamily: ink.fontFamily } : {}) });
      return;
    }
    if (ink) {
      if (selectedEdge !== null) setSelectedEdge(null);
      if (engaged !== null) setEngaged(null);
      if (e.shiftKey) {
        const next = new Set(inkSelection);
        if (!next.delete(ink.id)) next.add(ink.id);
        setInkSelection(next);
        return;
      }
      const keep = inkSelection.has(ink.id);
      const inkIds = keep ? inkSelection : new Set([ink.id]);
      const cardIds = keep ? selection : new Set<string>();
      if (!keep) {
        setInkSelection(inkIds);
        if (selection.size > 0) setSelection(cardIds);
      }
      beginMove(cardIds, inkIds, world);
      return;
    }
    const id = target?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
    if (id && isDoubleTap(id)) {
      // Double-click engages a live artifact so its iframe receives pointer events until Esc / click away.
      const kind = board.cards.find((c) => c.id === id)?.kind;
      if (kind !== "x-post" && kind !== "image" && kind !== "trace") setEngaged(id);
      return;
    }
    if (id) {
      if (selectedEdge !== null) setSelectedEdge(null);
      if (e.shiftKey && selection.has(id)) {
        setSelection(new Set([...selection].filter((s) => s !== id)));
        return;
      }
      const keep = selection.has(id);
      const ids = keep ? selection : new Set(e.shiftKey ? [...selection, id] : [id]);
      const inkIds = keep || e.shiftKey ? inkSelection : new Set<string>();
      if (!sameSet(selection, ids)) setSelection(ids);
      if (inkIds !== inkSelection) setInkSelection(inkIds);
      if (engaged !== id) setEngaged(null);
      beginMove(ids, inkIds, world);
      return;
    }
    if (engaged !== null) setEngaged(null);
    const edgeFrame = frameEdgeAt(board.frames, world, FRAME_EDGE_HIT_PX / z);
    if (edgeFrame) return startFrameDrag(e, edgeFrame, world);
    const edge = edgeAt(frames, board.edges, world, EDGE_HIT_PX / z);
    if (edge) {
      setSelectedEdge(edge);
      if (selection.size > 0) setSelection(new Set());
      if (inkSelection.size > 0) setInkSelection(new Set());
      return;
    }
    if (selectedEdge !== null) setSelectedEdge(null);
    // Dragging anywhere inside the rigging box moves the whole selection.
    const box = e.shiftKey ? null : selectionBounds(selectedCards, selectedShapes);
    if (box && containsPoint(box, world)) {
      beginMove(selection, inkSelection, world);
      return;
    }
    const base = e.shiftKey ? selection : new Set<string>();
    const baseInk = e.shiftKey ? inkSelection : new Set<string>();
    const baseNotes = e.shiftKey ? selectedNotes : NO_NOTES;
    if (!sameSet(selection, base)) setSelection(base);
    if (!sameSet(inkSelection, baseInk)) setInkSelection(baseInk);
    const prev: SelectionSnapshot = { cards: selection, ink: inkSelection, notes: selectedNotes, frame: selectedFrame, edge: selectedEdge };
    begin({ kind: "marquee", origin: world, last: world, moved: false, base, baseInk, baseNotes, prev });
  };

  /** Rigging box handle press: resize, rotate, endpoint drag, or curve bend from a pointerdown snapshot. */
  const rigHandleDown = (handle: RigHandle, e: ReactPointerEvent<SVGGElement>): void => {
    if (e.button !== 0 || tool !== "select" || spaceHeld) return;
    e.stopPropagation();
    e.preventDefault();
    capturePointer(e.pointerId);
    const present = state.present();
    if ((handle === "s" || handle === "n") && selection.size === 1 && inkSelection.size === 0) {
      const card = present.cards.find((c) => selection.has(c.id));
      // Double-click the top or bottom handle: back to auto height, as one undoable step.
      if (card && isAutoFitKind(card.kind) && isDoubleTap(`fit:${card.id}`)) {
        state.commitBoard({ ...present, cards: present.cards.map((c) => (c.id === card.id ? fitToContent(c, contentHeights.get(c.id)) : c)) });
        return;
      }
    }
    if (handle === "mid") {
      const lone = inkSelection.size === 1 && selection.size === 0 ? present.ink.find((sh) => inkSelection.has(sh.id)) : undefined;
      if (lone && isLineShape(lone) && isDoubleTap(`mid:${lone.id}`)) {
        state.commitBoard({ ...present, ink: present.ink.map((sh) => (sh.id === lone.id ? setLineRouting(lone, "straight") : sh)) });
        return;
      }
    }
    const world = screenToWorld(cameraRef.current, localPoint(e));
    const worldEl = worldRef.current;
    const targetIndex = createSnapTargetIndex(snapTargets(present));
    const cardEls = new Map<string, HTMLElement>();
    const baseFrameMap = new Map<string, Frame>();
    for (const c of present.cards) {
      baseFrameMap.set(c.id, c.frame);
      if (selection.has(c.id)) {
        const el = worldEl?.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(c.id)}"]`);
        if (el) cardEls.set(c.id, el);
      }
    }
    const edgeBindings: DragEdgeBinding[] = [];
    if (selection.size > 0 && worldEl) {
      for (const edge of present.edges) {
        const fromMoved = selection.has(edge.from);
        const toMoved = selection.has(edge.to);
        if (!fromMoved && !toMoved) continue;
        const fromBase = baseFrameMap.get(edge.from);
        const toBase = baseFrameMap.get(edge.to);
        if (!fromBase || !toBase) continue;
        const gEl = worldEl.querySelector<SVGGElement>(`g[data-edge-id="${CSS.escape(edge.id)}"]`);
        if (!gEl) continue;
        edgeBindings.push({
          edge,
          fromMoved,
          toMoved,
          fromBase,
          toBase,
          shaftEl: gEl.querySelector<SVGPathElement>("path[data-edge-shaft]"),
          arrowEl: gEl.querySelector<SVGPathElement>("path[data-edge-arrow]"),
          midEl: gEl.querySelector<SVGCircleElement>("circle[data-edge-mid]"),
        });
      }
    }
    const carried = carriedKeys(selection, inkSelection);
    const followerIds = new Set(boundFollowers(present.ink, carried, inkSelection));
    const followers = present.ink.filter((sh): sh is LineInk => followerIds.has(sh.id) && isLineInk(sh));
    const previewIds = new Set([...inkSelection, ...followerIds]);
    const hiddenInkEls: SVGElement[] = [];
    if (worldEl) {
      for (const id of previewIds) {
        const el = worldEl.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`);
        if (el) hiddenInkEls.push(el);
      }
    }
    const affectedEdgeIds = new Set(edgeBindings.map((eb) => eb.edge.id));
    const pinnedNotes: RigDomBindings["pinnedNotes"][number][] = [];
    for (const m of present.marks) {
      if (!m.note || m.status === "resolved") continue;
      const ref = markRef(m);
      if (!ref) continue;
      const hit =
        (ref.kind === "card" && selection.has(ref.id)) ||
        (ref.kind === "shape" && previewIds.has(ref.id)) ||
        (ref.kind === "edge" && affectedEdgeIds.has(ref.id));
      if (!hit) continue;
      pinnedNotes.push({
        mark: m,
        ref,
        el: worldEl?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(m.id)}"]`) ?? null,
        leaderEl: worldEl?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(m.id)}"]`) ?? null,
      });
    }
    const dom: RigDomBindings = { targetIndex, cardEls, edgeBindings, followers, hiddenInkEls, pinnedNotes };
    begin({ kind: "rig", handle, origin: world, base: present, cardIds: selection, inkIds: inkSelection, result: null, dom });
    setRigActive(handle);
  };
  const rigHandleRef = useRef(rigHandleDown);
  rigHandleRef.current = rigHandleDown;
  const onRigHandle = useCallback((handle: RigHandle, e: ReactPointerEvent<SVGGElement>) => rigHandleRef.current(handle, e), []);

  const dragRig = (g: Extract<Gesture, { kind: "rig" }>, world: Point, e: PendingMove): void => {
    const b = g.base;
    const sel = { cards: b.cards, shapes: b.ink, selectedCardIds: g.cardIds, selectedInkIds: g.inkIds, startPointer: g.origin, pointer: world };
    let next: Board;
    let readout: RigReadout | null;
    if (g.handle === "rotate") {
      const r = rotateSelection({ ...sel, shiftKey: e.shiftKey });
      next = withRig(b, r);
      readout = { kind: "angle", rad: r.angle };
    } else if (g.handle === "start" || g.handle === "end" || g.handle === "mid") {
      const line = b.ink.find((sh) => g.inkIds.has(sh.id));
      if (!line || !isLineInk(line)) return;
      const moved = g.handle === "mid" ? moveEndpoint(line, "mid", world, e.shiftKey) : dragLineEnd(line, g.handle, world, e.shiftKey, g.dom.targetIndex);
      next = { ...b, ink: b.ink.map((sh) => (sh.id === line.id ? moved : sh)) };
      // Endpoints show the segment angle; bending the curve shows nothing.
      readout = g.handle === "mid" ? null : { kind: "angle", rad: Math.atan2(moved.y2 - moved.y1, moved.x2 - moved.x1) };
    } else {
      const r = resizeSelection({ ...sel, handle: g.handle, shiftKey: e.shiftKey, altKey: e.altKey });
      next = lockResizedHeights(b, withRig(b, r), g.handle);
      readout = { kind: "size", w: r.bounds.w, h: r.bounds.h };
    }

    const nextSelectedCards: Card[] = [];
    const movedCardFrames = new Map<string, Frame>();
    for (const c of next.cards) {
      if (!g.cardIds.has(c.id)) continue;
      nextSelectedCards.push(c);
      movedCardFrames.set(c.id, c.frame);
      const el = g.dom.cardEls.get(c.id);
      if (el) {
        journal.style(el, "transform", `translate3d(${c.frame.x}px, ${c.frame.y}px, 0)`);
        journal.style(el, "width", `${c.frame.w}px`);
        journal.style(el, "height", `${c.frame.h}px`);
      }
    }

    const nextSelectedShapes: InkShape[] = [];
    for (const sh of next.ink) {
      if (g.inkIds.has(sh.id)) nextSelectedShapes.push(sh);
    }

    let updatedFollowers: LineInk[] = [];
    if (g.dom.followers.length > 0) {
      const overrides = new Map<string, SnapTarget>();
      for (const c of nextSelectedCards) overrides.set(targetKey("card", c.id), { kind: "card", id: c.id, bounds: c.frame, rotation: 0, outline: "rect" });
      for (const sh of nextSelectedShapes) {
        if (isClosedShape(sh)) overrides.set(targetKey("shape", sh.id), { kind: "shape", id: sh.id, bounds: shapeBounds(sh), rotation: sh.rotation ?? 0, outline: sh.kind });
        else if (sh.kind === "text" && sh.text.trim().length > 0) {
          overrides.set(targetKey("shape", sh.id), { kind: "shape", id: sh.id, bounds: shapeBounds(sh), rotation: sh.rotation ?? 0, outline: "rect" });
        }
      }
      updatedFollowers = followLinesWithOverrides(g.dom.followers, g.dom.targetIndex.byKey, overrides);
    }

    const z = cameraRef.current.z;
    if (g.dom.edgeBindings.length > 0) {
      const headSize = 7 / z;
      for (const eb of g.dom.edgeBindings) {
        const a = eb.fromMoved ? (movedCardFrames.get(eb.edge.from) ?? eb.fromBase) : eb.fromBase;
        const bFrame = eb.toMoved ? (movedCardFrames.get(eb.edge.to) ?? eb.toBase) : eb.toBase;
        const paths = edgePaths(a, bFrame, eb.edge, headSize);
        if (eb.shaftEl) journal.attr(eb.shaftEl, "d", paths.shaft);
        if (eb.arrowEl) journal.attr(eb.arrowEl, "d", paths.head);
        if (eb.midEl) {
          journal.attr(eb.midEl, "cx", String(paths.mid.x));
          journal.attr(eb.midEl, "cy", String(paths.mid.y));
        }
      }
    }

    if (g.dom.hiddenInkEls.length > 0) {
      for (let i = 0; i < g.dom.hiddenInkEls.length; i++) journal.style(g.dom.hiddenInkEls[i]!, "display", "none");
      activeInkRef.current?.setPreviewShapes([...nextSelectedShapes, ...updatedFollowers]);
    }

    if (g.dom.pinnedNotes.length > 0) {
      const shapeById = new Map<string, InkShape>();
      for (const sh of nextSelectedShapes) shapeById.set(sh.id, sh);
      for (const sh of updatedFollowers) shapeById.set(sh.id, sh);
      for (const n of g.dom.pinnedNotes) {
        if (!n.mark.note) continue;
        let box: Bounds | null = null;
        if (n.ref.kind === "card") box = movedCardFrames.get(n.ref.id) ?? null;
        else if (n.ref.kind === "shape") {
          const sh = shapeById.get(n.ref.id);
          if (sh) box = shapeBounds(sh);
        } else if (n.ref.kind === "edge") {
          const eb = g.dom.edgeBindings.find((x) => x.edge.id === n.ref.id);
          if (eb) {
            const a = eb.fromMoved ? (movedCardFrames.get(eb.edge.from) ?? eb.fromBase) : eb.fromBase;
            const bFrame = eb.toMoved ? (movedCardFrames.get(eb.edge.to) ?? eb.toBase) : eb.toBase;
            const mid = edgeGeometry(a, bFrame, eb.edge).mid;
            box = { x: mid.x, y: mid.y, w: 0, h: 0 };
          }
        }
        if (!box) continue;
        const at = noteAnchor(box, n.mark.note);
        if (n.el) journal.style(n.el, "transform", `translate3d(${at.x}px, ${at.y}px, 0)`);
        if (n.leaderEl) journal.attr(n.leaderEl, "d", leaderPath(box, n.mark.note));
      }
    }

    // Store result for pointerup commit; update only RiggingBox so App and the rest of the board perform 0 renders.
    if (updatedFollowers.length > 0) {
      const fMap = new Map(updatedFollowers.map((f) => [f.id, f]));
      g.result = { ...next, ink: next.ink.map((sh) => fMap.get(sh.id) ?? sh) };
    } else {
      g.result = next;
    }
    rigRef.current?.setLive({ cards: nextSelectedCards, shapes: nextSelectedShapes, readout });
  };

  /** Endpoint handle drag: Shift snaps the angle; otherwise the end magnet-snaps to a port in range, or comes loose. */
  const dragLineEnd = (line: LineInk, end: LineEnd, world: Point, shift: boolean, targetIndex: SnapTargetIndex): LineInk => {
    const p = shift ? lineEnd(moveEndpoint(line, end, world, true), end) : world;
    const hit = shift ? null : findSnapIndexed(p, targetIndex, SNAP_RADIUS_PX / cameraRef.current.z, otherEndKey(line, end));
    showSnap(hit ? [hit] : NO_HITS);
    return placeEndpoint(line, end, p, hit);
  };

  /**
   * On or near any canvas object (ink shape, card, edge, agent primitive, frame): a note pinned to it with a dashed
   * leader. On empty floor: a free-floating sticky note.
   */
  const startNote = (world: Point): void => {
    const present = state.present();
    const ref = noteTargetAt({ ...present, ink: visibleInk(present) }, world, NOTE_SNAP_PX / cameraRef.current.z);
    const box = ref ? targetLookup(present)(ref) : null;
    const shape = ref?.kind === "shape" ? present.ink.find((sh) => sh.id === ref.id) : undefined;
    const obstacles = noteObstacles(present);
    const at = shape && isLineShape(shape) && shape.kind === "arrow" ? arrowNoteSpot(shape, obstacles) : box ? noteSpotBeside(box, world, obstacles) : world;
    const mark: Mark = {
      id: newId("local"),
      label: nextMarkLabel(present.marks),
      cardId: ref?.kind === "card" ? ref.id : null,
      ...(box && ref ? { targetRef: ref } : {}),
      status: "open",
      note: { text: "", ...noteOffsetAt(box, at), ...toneField(noteToneRef.current) },
    };
    state.commitBoard({ ...present, marks: [...present.marks, mark] });
    setSelectedNotes(NO_NOTES);
    setFocusMark(mark.id);
    afterCreate();
  };

  const startDraw = (e: ReactPointerEvent, world: Point): void => {
    const rough = SHAPE_TOOLS[tool];
    const linear = rough === "line" || rough === "arrow";
    const targetIndex = linear ? createSnapTargetIndex(snapTargets(state.present())) : null;
    const startHit = targetIndex ? findSnapIndexed(world, targetIndex, SNAP_RADIUS_PX / cameraRef.current.z) : null;
    const start = startHit?.point ?? world;
    const g: Extract<Gesture, { kind: "draw" }> = {
      kind: "draw",
      id: newId("ink"),
      seed: newSeed(),
      drawKind: rough ?? "stroke",
      recognize: tool === "autoshape",
      size: PEN_PX / cameraRef.current.z,
      points: rough ? [] : [[world.x, world.y, e.pointerType === "pen" ? e.pressure : 0.5]],
      x1: start.x,
      y1: start.y,
      x2: start.x,
      y2: start.y,
      fill: Boolean(rough && e.altKey && (rough === "rect" || rough === "ellipse" || rough === "diamond")),
      fromCard: rough === "arrow" && startHit?.target.kind === "card" ? startHit.target.id : null,
      targetIndex,
      startHit,
      endHit: null,
    };
    showSnap(startHit ? [startHit] : NO_HITS);
    activeInkRef.current?.setDraft(materializeDraw(g, arrowPrefsRef.current));
    begin(g);
  };

  /** A second touch finger: drop a gesture that has written nothing yet and pinch instead. False keeps the gesture. */
  const startPinch = (e: ReactPointerEvent<HTMLDivElement>): boolean => {
    const g = gestureRef.current;
    const touches = [...touchesRef.current];
    const [a, b] = touches;
    if (touches.length !== 2 || !a || !b || (g && !PINCH_PREEMPTS.has(g.kind) && !(g.kind === "move" && !g.moved))) return false;
    capturePointer(e.pointerId);
    e.preventDefault();
    panFrame.cancel();
    activeInkRef.current?.setDraft(null);
    selectionRef.current?.setMarquee(null);
    selectionRef.current?.setLasso(null);
    showSnap(NO_HITS);
    begin({ kind: "pinch", start: cameraRef.current, ids: [a[0], b[0]], from: [a[1], b[1]] });
    return true;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (diveId) return;
    stopCameraMotion();
    const screen = localPoint(e);
    if (e.pointerType === "touch") {
      touchesRef.current.set(e.pointerId, screen);
      if (touchesRef.current.size > 1) {
        startPinch(e);
        return;
      }
    }
    if (selectedNotes.size > 0 && !e.shiftKey) setSelectedNotes(NO_NOTES);
    const world = screenToWorld(cameraRef.current, screen);
    const panning = e.button === 1 || e.button === 2 || spaceHeld || tool === "hand";
    // A text press never captures: the fresh textarea must keep focus through pointerup.
    if (panning || tool !== "text") capturePointer(e.pointerId);
    // Middle-drag, right-drag, Space+drag and the Hand tool all share the imperative camera fast path.
    if (panning) {
      e.preventDefault();
      begin({ kind: "pan", last: screen, xs: [{ t: e.timeStamp, x: screen.x }], ys: [{ t: e.timeStamp, x: screen.y }], velocity: { x: 0, y: 0 }, at: e.timeStamp });
      return;
    }
    if (tool === "select") return startSelect(e, world);
    if (tool === "note") {
      // Keep the browser's mousedown focus change from blurring (and discarding) the fresh, auto-focused note.
      e.preventDefault();
      return startNote(world);
    }
    if (tool === "text") {
      e.preventDefault();
      // A press while a draft is open commits it (blur) and starts the next one where the pointer is.
      if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
      setTextDraft({ key: newId("text"), x: world.x, y: world.y });
      return;
    }
    if (tool === "erase") {
      const present = state.present();
      const visual = drawnInk(present);
      const result = eraseAt(present, world, ERASE_PX / cameraRef.current.z, { visual });
      state.setDraft(result);
      begin({ kind: "erase", result, last: world, trail: [], visual });
      return;
    }
    if (tool === "bucket") {
      const present = state.present();
      state.commitBoard(bucketFill(present, world, drawnInk(present)));
      return;
    }
    if (tool === "laser") {
      laserRef.current?.push(screen.x, screen.y);
      begin({ kind: "laser" });
      return;
    }
    if (tool === "lasso") {
      if (selectedEdge !== null) setSelectedEdge(null);
      if (selection.size > 0) setSelection(new Set());
      if (inkSelection.size > 0) setInkSelection(new Set());
      begin({ kind: "lasso", points: [world] });
      return;
    }
    if (tool === "frame") {
      begin({ kind: "frame-draw", origin: world });
      return;
    }
    startDraw(e, world);
  };

  const dragMove = (g: Extract<Gesture, { kind: "move" }>, world: Point, altKey = false): void => {
    const dx = world.x - g.origin.x;
    const dy = world.y - g.origin.y;
    const z = cameraRef.current.z;
    if (!g.moved && Math.hypot(dx, dy) * z < DRAG_SLOP_PX) return;
    if (!g.moved) {
      g.moved = true;
      markDragging();
      g.session = createMoveSession(g.ids, g.inkIds, true);
    }
    const session = g.session;
    if (!session) return;
    const m = session.movingBounds;
    const snap = altKey ? { dx: 0, dy: 0, guides: [] } : snapMoveIndexed({ x: m.x + dx, y: m.y + dy, w: m.w, h: m.h }, session.snapIndex, SNAP_THRESHOLD_PX / z);
    g.lastDx = dx + snap.dx;
    g.lastDy = dy + snap.dy;
    g.lastGuides = snap.guides;
    flushDragDom(session, g.lastDx, g.lastDy, g.lastGuides);
  };

  /** Line / arrow tool at rest: preview the port a new stroke would start from. */
  const trackSnap = (world: Point): void => {
    const hit = hoverTargetIndex ? findSnapIndexed(world, hoverTargetIndex, SNAP_RADIUS_PX / cameraRef.current.z) : null;
    showSnap(hit ? [hit] : NO_HITS);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const g = gestureRef.current;
    if (!g) {
      if ((tool === "arrow" || tool === "line") && !spaceHeld) trackSnap(screenToWorld(cameraRef.current, localPoint(e)));
      if ((tool === "select" || tool === "hand") && !diveId && !searchOpen) {
        const hit = e.target instanceof Element ? (e.target.closest<HTMLElement>(".card[data-card-id]")?.dataset.cardId ?? null) : null;
        if (hit !== hoverPendingRef.current) {
          hoverPendingRef.current = hit;
          if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
          if (hit === null) {
            hoverTimerRef.current = null;
            setHoverCardId(null);
          } else {
            hoverTimerRef.current = setTimeout(() => {
              hoverTimerRef.current = null;
              setHoverCardId(hit);
            }, HOVER_INTENT_MS);
          }
        }
      }
      return;
    }
    const screen = localPoint(e);
    if (e.pointerType === "touch" && touchesRef.current.has(e.pointerId)) touchesRef.current.set(e.pointerId, screen);
    if (g.kind === "pinch") {
      const [a, b] = g.ids;
      const pa = touchesRef.current.get(a);
      const pb = touchesRef.current.get(b);
      if (!pa || !pb) return;
      cameraRef.current = pinchCamera(g.start, g.from, [pa, pb]);
      panFrame.schedule();
      return;
    }
    if (g.kind === "pan") {
      // Fold every move into the camera now; the DOM write lands once per frame.
      cameraRef.current = panBy(cameraRef.current, screen.x - g.last.x, screen.y - g.last.y);
      panFrame.schedule();
      g.last = screen;
      const vx = trackVelocity(g.xs, { t: e.timeStamp, x: screen.x });
      const vy = trackVelocity(g.ys, { t: e.timeStamp, x: screen.y });
      g.xs = vx.samples;
      g.ys = vy.samples;
      g.velocity = { x: vx.velocity, y: vy.velocity };
      g.at = e.timeStamp;
      return;
    }
    if (g.kind === "laser") {
      laserRef.current?.push(screen.x, screen.y);
      return;
    }
    const world = screenToWorld(cameraRef.current, screen);
    // Path-shaped gestures keep every sample; anything that paints waits for the next frame, so a 120-240 Hz
    // pointer never renders (or reads layout) more than once per frame.
    if (g.kind === "draw" && g.drawKind === "stroke") g.points.push([world.x, world.y, e.pointerType === "pen" ? e.pressure : 0.5]);
    else if (g.kind === "lasso") g.points.push(world);
    else if (g.kind === "erase") g.trail.push(world);
    pendingMoveRef.current = { world, altKey: e.altKey, shiftKey: e.shiftKey };
    gestureFrame.schedule();
  };

  /** Paint the latest pointer sample of the active drag: one DOM / draft update per animation frame. */
  const flushGestureMove = (): void => {
    const g = gestureRef.current;
    const m = pendingMoveRef.current;
    pendingMoveRef.current = null;
    if (!g || !m) return;
    const world = m.world;
    switch (g.kind) {
      case "note-move":
        return dragNote(g, world, m.altKey);
      case "note-resize":
        return dragNoteResize(g, world);
      case "edge-bend":
        return dragEdgeBend(g, world);
      case "move":
        return dragMove(g, world, m.altKey);
      case "frame-move":
        return dragFrame(g, world);
      case "frame-draw":
        selectionRef.current?.setFramePreview(normalizeRect(g.origin, world));
        return;
      case "lasso":
        selectionRef.current?.setLasso(g.points);
        return;
      case "rig":
        return dragRig(g, world, m);
      case "marquee": {
        g.last = world;
        if (!g.moved && Math.hypot(world.x - g.origin.x, world.y - g.origin.y) * cameraRef.current.z >= DRAG_SLOP_PX) g.moved = true;
        if (!g.moved) return;
        const rect = normalizeRect(g.origin, world);
        selectionRef.current?.setMarquee(rect);
        const hit = selectInMarquee(board.cards, visibleInk(board), rect);
        const nextSel = new Set([...g.base, ...hit.cardIds]);
        const nextInk = new Set([...g.baseInk, ...hit.inkIds]);
        const nextNotes = new Set([...g.baseNotes, ...notesInRect(board.marks, targets, rect)]);
        if (!sameSet(live.current.selection, nextSel)) setSelection(nextSel);
        if (!sameSet(live.current.inkSelection, nextInk)) setInkSelection(nextInk);
        if (!sameSet(live.current.selectedNotes, nextNotes)) setSelectedNotes(nextNotes);
        return;
      }
      case "draw": {
        if (g.drawKind !== "stroke") {
          const from = g.startHit && targetKey(g.startHit.target.kind, g.startHit.target.id);
          g.endHit = g.targetIndex ? findSnapIndexed(world, g.targetIndex, SNAP_RADIUS_PX / cameraRef.current.z, from) : null;
          const end = g.endHit?.point ?? world;
          g.x2 = end.x;
          g.y2 = end.y;
          if (g.targetIndex) showSnap([g.startHit, g.endHit].filter((h): h is SnapHit => h !== null));
        }
        activeInkRef.current?.setDraft(materializeDraw(g, arrowPrefsRef.current));
        return;
      }
      case "erase": {
        const radius = ERASE_PX / cameraRef.current.z;
        let result = g.result;
        for (const p of g.trail) {
          result = eraseAt(result, p, radius, { from: g.last, visual: g.visual });
          g.last = p;
        }
        g.trail.length = 0;
        if (result === g.result) return;
        g.result = result;
        state.setDraft(result);
        return;
      }
    }
  };

  flushMoveRef.current = flushGestureMove;

  /**
   * Escape or `pointercancel` mid-gesture: drop the queued frame, rewind every DOM write and live preview to the
   * pre-gesture picture, and release the pointer. Nothing reaches the board, the server, or undo.
   */
  const abortGesture = (): boolean => {
    const g = gestureRef.current;
    if (!g) return false;
    pendingMoveRef.current = null;
    gestureFrame.cancel();
    begin(null);
    cancelGesture(g.kind, {
      journal,
      settleCamera: () => {
        panFrame.cancel();
        applyCamera(cameraRef.current, true);
      },
      clearDraft: () => {
        state.setDraft(null);
        activeInkRef.current?.setPreviewShapes(null);
      },
      clearInkDraft: () => {
        activeInkRef.current?.setDraft(null);
        activeInkRef.current?.setPreviewShapes(null);
      },
      clearOverlays: () => {
        const overlay = selectionRef.current;
        overlay?.setMarquee(null);
        overlay?.setLasso(null);
        overlay?.setFramePreview(null);
        overlay?.setGuides([]);
        showSnap(NO_HITS);
      },
      endRig: () => {
        rigRef.current?.setDragOffset(0, 0, false);
        rigRef.current?.setLive(null);
        setRigActive(null);
      },
      restoreSelection: () => {
        if (g.kind !== "marquee") return;
        setSelection(g.prev.cards);
        setInkSelection(g.prev.ink);
        setSelectedNotes(g.prev.notes);
        setSelectedFrame(g.prev.frame);
        setSelectedEdge(g.prev.edge);
      },
    });
    if (g.kind === "note-resize") {
      const text = g.el?.querySelector("textarea");
      if (text) autoGrow(text);
    }
    const pointer = capturedPointerRef.current;
    capturedPointerRef.current = null;
    if (pointer !== null && rootRef.current?.hasPointerCapture(pointer)) rootRef.current.releasePointerCapture(pointer);
    return true;
  };
  abortGestureRef.current = abortGesture;

  /** The OS or browser took the pointer (palm rejection, a system gesture): abort, never commit a half-finished drag. */
  const onPointerCancel = (e: ReactPointerEvent<HTMLDivElement>): void => {
    touchesRef.current.delete(e.pointerId);
    const g = gestureRef.current;
    if (!g || (g.kind === "pinch" && !g.ids.includes(e.pointerId))) return;
    abortGesture();
  };

  const finishDraw = (shape: InkShape): void => {
    activeInkRef.current?.setDraft(null);
    if (!isShapeBigEnough(shape, cameraRef.current.z)) return;
    const present = state.present();
    const b = shapeBounds(shape);
    const hit = cardAt(present.cards, { x: b.x + b.w / 2, y: b.y + b.h / 2 });
    const target = hit && shapeLivesInsideCard(shape, hit.frame) ? hit : null;
    const placed: InkShape = target
      ? supportsSectionAnchor(target)
        ? { ...shape, cardId: target.id, sectionAnchor: buildDocumentAnchor(shape, target.frame, currentCardScrollTop(target.id)) }
        : { ...shape, cardId: target.id }
      : shape;
    state.commitBoard({ ...present, ink: [...present.ink, placed] });
    if (target && supportsSectionAnchor(target)) resolveAndPatchAnchor(placed, target);
    // Back on Select, the shape just drawn is the selection, ready to restyle or drag. Text keeps its own flow.
    if (afterCreate() && placed.kind !== "text") {
      setSelection(new Set());
      setInkSelection(new Set([placed.id]));
    }
  };

  const finishFrameMove = (g: Extract<Gesture, { kind: "frame-move" }>): void => {
    endMoveDom(g.session);
    if (!g.moved) return;
    state.commitBoard(moveFrame(g.session?.base ?? g.base, g.id, g.dx, g.dy));
  };

  const finishFrameDraw = (g: Extract<Gesture, { kind: "frame-draw" }>, world: Point): void => {
    selectionRef.current?.setFramePreview(null);
    const rect = normalizeRect(g.origin, world);
    const z = cameraRef.current.z;
    if (rect.w * z < MIN_FRAME_SIZE || rect.h * z < MIN_FRAME_SIZE) return;
    const id = newId("frame");
    state.commitBoard(addFrame(state.present(), id, rect));
    setSelectedFrame(id);
    afterCreate();
  };

  const finishLasso = (g: Extract<Gesture, { kind: "lasso" }>): void => {
    selectionRef.current?.setLasso(null);
    const present = state.present();
    const resolved = resolveBoardInk(present.ink, present.cards, anchorLayoutsRef.current, present.frames);
    const visibleForLasso: Board = { ...present, ink: resolved.ink.filter((sh) => !resolved.hiddenIds.has(sh.id)) };
    const hit = lassoSelect(visibleForLasso, g.points);
    setSelection(new Set(hit.cards));
    setInkSelection(new Set(hit.ink));
    setSelectedNotes(new Set(notesInLasso(present.marks, targetLookup(visibleForLasso), g.points)));
  };

  const finalizeDraw = (g: Extract<Gesture, { kind: "draw" }>): InkShape => {
    if (g.drawKind === "stroke") return { id: g.id, seed: g.seed, kind: "stroke", size: g.size, points: g.points.slice() };
    return materializeDraw(g, arrowPrefsRef.current);
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    touchesRef.current.delete(e.pointerId);
    const g = gestureRef.current;
    if (!g) return;
    // Lifting a finger other than the pinch's two (a third touch) leaves the pinch running.
    if (g.kind === "pinch" && !g.ids.includes(e.pointerId)) return;
    // The release lands exactly where the last sample put it, even if that sample's frame has not painted yet.
    if (pendingMoveRef.current) flushGestureMove();
    gestureFrame.cancel();
    capturedPointerRef.current = null;
    begin(null);
    if (g.kind === "pinch") {
      panFrame.cancel();
      applyCamera(cameraRef.current, true);
      return;
    }
    if (g.kind === "frame-move") return finishFrameMove(g);
    if (g.kind === "frame-draw") return finishFrameDraw(g, screenToWorld(cameraRef.current, localPoint(e)));
    if (g.kind === "lasso") return finishLasso(g);
    if (g.kind === "laser") return;
    if (g.kind === "note-move") return finishNoteMove(g);
    if (g.kind === "note-resize") return finishNoteResize(g);
    if (g.kind === "edge-bend") return finishEdgeBend(g);
    if (g.kind === "pan") {
      panFrame.cancel();
      // A flick coasts to a stop with Apple's deceleration; a drag that ended at rest (or reduced motion) stops dead.
      if (e.timeStamp - g.at <= FLING_STALE_MS && Math.hypot(g.velocity.x, g.velocity.y) >= MIN_FLING_SPEED && !prefersReducedMotion()) {
        applyCamera(cameraRef.current, "hold");
        runCameraMotion({ kind: "inertia", velocity: g.velocity });
      } else applyCamera(cameraRef.current, true);
      return;
    }
    if (g.kind === "move") {
      endMoveDom(g.session);
      selectionRef.current?.setGuides([]);
      showSnap(NO_HITS);
      const base = g.session?.base;
      // Selecting is not an edit: a press without movement commits nothing, so it never reaches undo or the server.
      if (g.moved && base) {
        const nudged = nudgeSelection(base.cards, base.ink, g.ids, g.inkIds, g.lastDx, g.lastDy);
        const reconciled = reconcileMovedAnchors(
          nudged.shapes,
          base.ink,
          nudged.cards,
          g.ids,
          g.inkIds,
          g.lastDx,
          g.lastDy,
          anchorLayoutsRef.current,
          cardAt,
        );
        state.commitBoard(
          rebindMovedLines(
            withRig(base, { cards: nudged.cards, shapes: reconciled.shapes }),
            lineIdsIn(base.ink, g.inkIds),
            carriedKeys(g.ids, g.inkIds),
            SNAP_RADIUS_PX / cameraRef.current.z,
          ),
        );
        for (const item of reconciled.reanchor) resolveAndPatchAnchor(item.shape, item.card);
      }
    }
    if (g.kind === "rig") {
      journal.rewind();
      activeInkRef.current?.setPreviewShapes(null);
      rigRef.current?.setLive(null);
      showSnap(NO_HITS);
      setRigActive(null);
      if (g.result) state.commitBoard(resolveBindings(g.result));
      // Heights measured mid-gesture were held back; an `e` / `w` drag settles to the reflowed content now.
      for (const id of g.cardIds) {
        const measured = contentHeights.get(id);
        if (measured !== undefined) state.applyAutoFitHeight(id, measured);
      }
    }
    if (g.kind === "erase") {
      state.commitBoard(g.result);
      state.setDraft(null);
    }
    if (g.kind === "marquee") {
      selectionRef.current?.setMarquee(null);
      const present = state.present();
      if (!g.moved) {
        const inside = present.frames.findLast((f) => containsPoint(f, g.origin));
        if (inside) {
          setSelectedFrame(inside.id);
          setSelectedNotes(NO_NOTES);
          setSelectedEdge(null);
        }
      } else if (live.current.selection.size === 0 && live.current.inkSelection.size === 0 && live.current.selectedNotes.size === 0) {
        const rect = normalizeRect(g.origin, g.last);
        const touched = present.frames.findLast((f) => intersects(f, rect));
        if (touched) {
          setSelectedFrame(touched.id);
          setSelectedNotes(NO_NOTES);
          setSelectedEdge(null);
        }
      }
    }
    if (g.kind === "draw") {
      showSnap(NO_HITS);
      const to = g.endHit?.target;
      // Card → card with the arrow tool promotes to a lineage edge; anything else keeps its endpoint bindings on the ink.
      if (g.fromCard && to?.kind === "card" && to.id !== g.fromCard) {
        activeInkRef.current?.setDraft(null);
        connectCards(g.fromCard, to.id);
        if (afterCreate()) {
          setSelection(new Set());
          setInkSelection(new Set());
          setSelectedEdge(edgeId(g.fromCard, to.id));
        }
        return;
      }
      if (g.recognize) {
        const pts = g.points.slice();
        const fallback = finalizeDraw(g);
        void import("./engine/shapeRecognizer").then(({ recognizeShape }) => {
          const recognized = recognizeShape(pts);
          finishDraw(recognized ? { id: g.id, seed: g.seed, ...recognized } : fallback);
        });
        return;
      }
      finishDraw(finalizeDraw(g));
    }
  };

  // ── marks & text ──────────────────────────────────────────────────────────
  /** Sticky-note header press: drag moves the note (DOM-only until pointerup); a press without movement selects it. */
  const noteHeadDown = (id: string, e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || spaceHeld) return;
    const present = state.present();
    const mark = present.marks.find((m) => m.id === id);
    const at = mark ? notePosition(mark, targets) : null;
    if (!mark || !at) return;
    e.preventDefault();
    capturePointer(e.pointerId);
    const world = worldRef.current;
    const presentTargets = targetLookup(present);
    const snapBoxes: Bounds[] = [
      ...present.cards.map((c) => c.frame),
      ...present.frames,
      ...present.ink.flatMap((sh) => (isClosedShape(sh) || (sh.kind === "text" && sh.text.trim().length > 0) ? [rotatedShapeBounds(sh)] : [])),
      ...openNoteBoxes(present.marks, presentTargets).flatMap((n) => (n.key === noteKey(mark) ? [] : [n.box])),
    ];
    begin({
      kind: "note-move",
      id,
      origin: screenToWorld(cameraRef.current, localPoint(e)),
      start: at,
      frame: noteTargetBounds(mark, presentTargets),
      size: noteSizeOf(mark.note),
      el: world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(id)}"]`) ?? null,
      leaderEl: world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(id)}"]`) ?? null,
      snapIndex: createSnapIndex(snapBoxes),
      moved: false,
      at,
      shift: e.shiftKey,
    });
  };
  const noteHeadRef = useRef(noteHeadDown);
  noteHeadRef.current = noteHeadDown;
  const onNoteHead = useCallback((id: string, e: ReactPointerEvent<HTMLDivElement>) => noteHeadRef.current(id, e), []);

  const dragNote = (g: Extract<Gesture, { kind: "note-move" }>, world: Point, altKey = false): void => {
    const dx = world.x - g.origin.x;
    const dy = world.y - g.origin.y;
    const z = cameraRef.current.z;
    if (!g.moved && Math.hypot(dx, dy) * z < DRAG_SLOP_PX) return;
    if (!g.moved) markDragging();
    g.moved = true;
    const rawX = g.start.x + dx;
    const rawY = g.start.y + dy;
    const snap = altKey ? { dx: 0, dy: 0, guides: [] } : snapMoveIndexed({ x: rawX, y: rawY, w: g.size.w, h: g.size.h }, g.snapIndex, SNAP_THRESHOLD_PX / z);
    g.at = { x: rawX + snap.dx, y: rawY + snap.dy };
    if (g.el) journal.style(g.el, "transform", `translate3d(${g.at.x}px, ${g.at.y}px, 0)`);
    if (g.frame && g.leaderEl) journal.attr(g.leaderEl, "d", leaderPath(g.frame, { ...noteOffsetAt(g.frame, g.at), ...g.size }));
    selectionRef.current?.setGuides(snap.guides);
  };

  const finishNoteMove = (g: Extract<Gesture, { kind: "note-move" }>): void => {
    journal.rewind();
    selectionRef.current?.setGuides([]);
    if (!g.moved) {
      const mark = state.present().marks.find((m) => m.id === g.id);
      const key = mark ? noteKey(mark) : g.id;
      if (g.shift) {
        const next = new Set(live.current.selectedNotes);
        if (!next.delete(key)) next.add(key);
        setSelectedNotes(next);
        return;
      }
      setSelectedNotes(new Set([key]));
      setSelectedFrame(null);
      setSelectedEdge(null);
      setSelection(new Set());
      setInkSelection(new Set());
      g.el?.focus({ preventScroll: true });
      return;
    }
    const present = state.present();
    const offset = noteOffsetAt(g.frame, g.at);
    state.commitBoard({ ...present, marks: present.marks.map((m) => (m.id === g.id && m.note ? { ...m, note: { ...m.note, ...offset } } : m)) });
  };

  /** Edge / corner handle press: drag resizes the note (DOM-only until pointerup), clamped to `NOTE_MIN`..`NOTE_MAX`. */
  const noteResizeDown = (id: string, edge: NoteResizeEdge, e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || spaceHeld) return;
    const mark = state.present().marks.find((m) => m.id === id);
    const el = worldRef.current?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(id)}"]`) ?? null;
    if (!mark?.note || !el) return;
    e.preventDefault();
    e.stopPropagation();
    capturePointer(e.pointerId);
    const start = { w: mark.note.w ?? el.offsetWidth, h: mark.note.h ?? el.offsetHeight };
    begin({ kind: "note-resize", id, edge, origin: screenToWorld(cameraRef.current, localPoint(e)), start, el, size: start });
  };
  const noteResizeRef = useRef(noteResizeDown);
  noteResizeRef.current = noteResizeDown;
  const onNoteResize = useCallback((id: string, edge: NoteResizeEdge, e: ReactPointerEvent<HTMLDivElement>) => noteResizeRef.current(id, edge, e), []);

  const dragNoteResize = (g: Extract<Gesture, { kind: "note-resize" }>, world: Point): void => {
    g.size = resizeNote(g.start, g.edge, { x: world.x - g.origin.x, y: world.y - g.origin.y });
    if (!g.el) return;
    journal.style(g.el, "width", `${g.size.w}px`);
    journal.style(g.el, "min-height", `${g.size.h}px`);
    journal.attr(g.el, "data-sized", "");
    const text = g.el.querySelector("textarea");
    if (text) autoGrow(text);
  };

  /** One undoable commit per drag; the changed note PATCHes `noteSize` through the usual note sync (flushed with `keepalive` on reload). */
  const finishNoteResize = (g: Extract<Gesture, { kind: "note-resize" }>): void => {
    journal.rewind();
    const present = state.present();
    const mark = present.marks.find((m) => m.id === g.id);
    // `size` is only replaced by a pointermove, so a press without a drag leaves the note untouched.
    if (!mark?.note || g.size === g.start || (mark.note.w === g.size.w && mark.note.h === g.size.h)) return;
    state.commitBoard({ ...present, marks: present.marks.map((m) => (m === mark && m.note ? { ...m, note: { ...m.note, ...g.size } } : m)) });
  };

  const onNoteInput = useCallback((id: string, text: string) => {
    live.current.state.syncNote(id, text);
  }, []);

  /**
   * An edit ended. Save, Tab and blur keep the text (an empty unsaved note goes, except on a blur after typing);
   * Escape puts the last committed text back, or discards a note that never had any. Tab also spawns the next sticky
   * note beside this one (or below when that spot is taken), same tone, focused.
   */
  const onNoteCommit = useCallback((id: string, raw: string, via: NoteCommitVia, touched: boolean) => {
    const s = live.current.state;
    const present = s.present();
    const mark = present.marks.find((m) => m.id === id);
    if (!mark?.note) return;
    const saved = !isLocalNoteId(id);
    const outcome = noteEditOutcome({ via, text: raw.trim(), committed: mark.note.text, saved, fresh: !saved || mark.clientKey !== undefined, touched });
    let marks = present.marks;
    if (outcome.kind === "discard") marks = saved ? marks.map((m) => (m.id === id ? { ...m, status: "resolved" as const } : m)) : marks.filter((m) => m.id !== id);
    else if (outcome.text !== mark.note.text) marks = marks.map((m) => (m.id === id && m.note ? { ...m, note: { ...m.note, text: outcome.text } } : m));
    if (via === "tab") {
      const presentTargets = targetLookup(present);
      const at = notePosition(mark, presentTargets);
      const frame = noteTargetBounds(mark, presentTargets);
      if (at) {
        const tone = mark.note.tone;
        const height = worldRef.current?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(id)}"]`)?.offsetHeight ?? NOTE_H;
        const spot = tabNoteSpot(at, height, noteObstacles({ ...present, marks }), noteSizeOf(mark.note).w);
        const spawned: Mark = {
          id: newId("local"),
          label: nextMarkLabel(marks),
          cardId: frame ? mark.cardId : null,
          ...(frame && mark.targetRef ? { targetRef: mark.targetRef } : {}),
          status: "open",
          note: { text: "", ...noteOffsetAt(frame, spot), ...(tone ? { tone } : {}) },
        };
        marks = [...marks, spawned];
        setFocusMark(spawned.id);
      }
    } else {
      setFocusMark((f) => (f === id ? null : f));
    }
    if (marks !== present.marks) s.commitBoard({ ...present, marks });
    s.endNoteEdit(id);
    if (outcome.kind === "discard" && saved) void s.client.resolveMark(id);
  }, []);

  const onNoteEditing = useCallback((key: string, editing: boolean) => {
    setEditingNote((was) => (editing ? key : was === key ? null : was));
  }, []);

  /** Recolors the note being edited (its caret stays put), else every selected note; the tone also becomes the default for the next note. */
  const onNoteTonePick = useCallback(
    (tone: MarkTone) => {
      rememberNoteTone(tone);
      const { selectedNotes: keys, editingNote: editing, state: s } = live.current;
      const present = s.present();
      const next = toneNotes(present, editing === null ? keys : new Set([editing]), tone);
      if (next !== present) s.commitBoard(next);
    },
    [rememberNoteTone],
  );

  /** The Note tool's sub-bar sets the tone for new notes, and recolors a note while it is being written. */
  const onNoteBarTone = useCallback(
    (tone: MarkTone) => {
      rememberNoteTone(tone);
      const { editingNote: editing, state: s } = live.current;
      const present = s.present();
      const next = editing === null ? present : toneNotes(present, new Set([editing]), tone);
      if (next !== present) s.commitBoard(next);
    },
    [rememberNoteTone],
  );

  const onResolve = useCallback((id: string) => {
    const s = live.current.state;
    const present = s.present();
    s.commitBoard({ ...present, marks: present.marks.map((m) => (m.id === id ? { ...m, status: "resolved" } : m)) });
    if (!id.startsWith("local-")) void s.client.resolveMark(id);
  }, []);

  /** `null` cancels. Editing to empty removes the shape; a fresh draft with no text leaves nothing behind. */
  const onTextDone = (raw: string | null): void => {
    const at = textDraft;
    setTextDraft(null);
    if (!at || raw === null) return;
    const text = raw.trimEnd();
    if (at.editId) return commitTextEdit(at.editId, text);
    if (!text.trim()) return;
    const size = clampTextSize(TEXT_PX / cameraRef.current.z);
    finishDraw({ id: newId("ink"), seed: newSeed(), kind: "text", x: at.x, y: at.y + size, text, size });
  };

  const commitTextEdit = (id: string, text: string): void => {
    const present = state.present();
    const current = present.ink.find((sh) => sh.id === id);
    if (!current || current.kind !== "text" || current.text === text) return;
    const ink = text.trim() ? present.ink.map((sh) => (sh.id === id ? { ...current, text } : sh)) : present.ink.filter((sh) => sh.id !== id);
    if (!text.trim()) setInkSelection(new Set());
    state.commitBoard({ ...present, ink });
  };

  // ── agent canvas control: focus, inspect, fork ────────────────────────────
  const tidyAnimRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (tidyAnimRef.current !== null) cancelAnimationFrame(tidyAnimRef.current);
      if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    },
    [],
  );

  /** `focus_viewport` from an agent: ignored mid-gesture, while typing text, and in Deep Dive. */
  focusHandlerRef.current = (target: FocusTarget): void => {
    if (gestureRef.current || diveId || textDraft) return;
    const frame = target.cardId ? state.present().cards.find((c) => c.id === target.cardId)?.frame : undefined;
    const bounds = frame ?? target.bounds;
    const r = rootRectRef.current;
    if (!bounds || r.width <= 0 || r.height <= 0) return;
    glideCamera(fitBounds(bounds, { w: r.width, h: r.height }, undefined, 1, chromeInsetsRef.current), GLIDE_OMEGA_AUTO);
  };

  /**
   * A picked element becomes a card-anchored `#mN` note at the element's height (nudged down past any neighbouring
   * card or note), posted right away with `target.element`.
   */
  const onPicked = useCallback((cardId: string, picked: PickedElement) => {
    setInspectId(null);
    const s = live.current.state;
    const present = s.present();
    const card = present.cards.find((c) => c.id === cardId);
    if (!card) return;
    const dy = Math.min(Math.max(0, picked.rect.y), Math.max(0, card.frame.h - 40));
    const spot = clearNoteSpot({ x: card.frame.x + card.frame.w + PICKED_NOTE_DX, y: card.frame.y + dy }, noteObstacles(present));
    const mark: Mark = {
      id: newId("local"),
      label: nextMarkLabel(present.marks),
      cardId,
      status: "open",
      note: { text: "", ...noteOffsetAt(card.frame, spot) },
      element: picked.element,
    };
    s.commitBoard({ ...present, marks: [...present.marks, mark] });
    setFocusMark(mark.id);
    s.persistNoteNow(mark.id);
  }, []);

  const promptMutesRef = useRef<PromptMutes>(new Map());

  /**
   * A card script called `sendPrompt(text)`. Card content is untrusted, so nothing reaches the agent until the
   * human confirms the exact text; a decline mutes that card's prompts so a script cannot nag with dialogs.
   */
  const onCardPrompt = useCallback(
    (cardId: string, text: string) => {
      const s = live.current.state;
      const present = s.present();
      const card = present.cards.find((c) => c.id === cardId);
      const mutes = promptMutesRef.current;
      if (!card || isPromptMuted(mutes, cardId, Date.now())) return;
      if (!window.confirm(promptConfirmText(card.title, text))) {
        mutePrompts(mutes, cardId, Date.now());
        return showToast(`Prompt dismissed · muted “${card.title}” for ${PROMPT_MUTE_MS / 1000}s`);
      }
      const spot = clearNoteSpot({ x: card.frame.x + card.frame.w + PICKED_NOTE_DX, y: card.frame.y }, noteObstacles(present));
      const mark: Mark = {
        id: newId("local"),
        label: nextMarkLabel(present.marks),
        cardId,
        status: "open",
        note: { text: promptNoteText(card.title, text), ...noteOffsetAt(card.frame, spot) },
      };
      s.commitBoard({ ...present, marks: [...present.marks, mark] });
      s.persistNoteNow(mark.id);
      if (s.client.online) {
        void s.submitFeedback({ markIds: [mark.id], message: text });
      }
      showToast(s.client.online ? `Sent prompt to the agent as ${mark.label}` : "Offline — prompt kept as a local note");
    },
    [showToast],
  );

  const [sendingReview, setSendingReview] = useState(false);

  const unsubmittedMarks = useMemo(
    () => board.marks.filter((m) => m.authorKind !== "agent" && m.status === "open" && !m.submittedAt),
    [board.marks],
  );

  const onSubmitReview = useCallback(async () => {
    const s = live.current.state;
    if (!s.client.online) return showToast("Offline — notes stay local until reconnected");
    setSendingReview(true);
    try {
      const res = await s.submitFeedback();
      if (!res) showToast("Couldn’t send review to agent");
      else if (res.count === 0) showToast("No new notes to send");
      else showToast(`Sent ${res.count} ${res.count === 1 ? "note" : "notes"} to agent`);
    } finally {
      setSendingReview(false);
    }
  }, [showToast]);

  /** Per-note Send: waits for the note's own save, then sends that one mark. An unsaved note sends nothing, never the board. */
  const onSendMark = useCallback(
    async (id: string): Promise<boolean> => {
      const s = live.current.state;
      if (!s.client.online) {
        showToast("Offline — note stays local until reconnected");
        return false;
      }
      const res = await s.submitFeedback({ markIds: [id] });
      if (!res) showToast("Couldn’t send note to agent");
      else if (res.count === 0) showToast("Nothing sent — this note isn’t saved yet");
      else showToast(`Sent ${res.markIds[0] ?? id} to agent`);
      return res !== null && res.count > 0;
    },
    [showToast],
  );

  const onCopyForAgent = useCallback(
    async (id: string): Promise<boolean> => {
      const present = live.current.state.present();
      const mark = findNote(present.marks, id);
      if (!mark) return false;
      const title = present.cards.find((c) => c.id === mark.cardId)?.title ?? null;
      const ok = await writeClipboard(agentPasteBlock(mark, title));
      showToast(ok ? "Copied — paste it to your agent" : "Couldn’t copy to clipboard");
      return ok;
    },
    [showToast],
  );

  const onNotify = useCallback((text: string) => showToast(text), [showToast]);
  const onReverted = useCallback(() => void live.current.state.refresh(), []);

  /** Human 1-click fork: the server places the variant and its lineage edge; SSE skips our own write, so refresh. */
  const onFork = useCallback(
    (cardId: string) => {
      const s = live.current.state;
      void s.client.forkCard(cardId).then((id) => {
        if (!id) return showToast("Couldn’t fork that card");
        void s.refresh().then(() => setSelection(new Set([id])));
      });
    },
    [showToast],
  );

  /**
   * Live content height from a card's document. Ignored while the card is borrowed by the Deep Dive (laid out
   * at the modal's width) or under an active move / resize gesture; the gesture's end re-checks it.
   */
  const diveIdRef = useRef(diveId);
  diveIdRef.current = diveId;
  const onContentHeight = useCallback((cardId: string, h: number) => {
    const s = live.current.state;
    if (diveIdRef.current === cardId || s.draggingRef.current.has(cardId)) return;
    s.applyAutoFitHeight(cardId, h);
  }, []);

  /** Escape from inside an engaged card's iframe: disengage and hand the keyboard back to the board. */
  const onCardEscape = useCallback((cardId: string) => {
    if (live.current.engaged !== cardId) return;
    setEngaged(null);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.focus();
  }, []);

  /** A Deep Dive pen stroke lands on the board as ink: one undoable step, saved with the canvas. */
  const onDiveStroke = useCallback((shape: InkShape) => {
    const s = live.current.state;
    const present = s.present();
    s.commitBoard({ ...present, ink: [...present.ink, shape] });
  }, []);

  const onDiveStrokeAnchor = useCallback((shapeId: string, cardId: string, anchor: SectionAnchor) => {
    live.current.state.patchShapeAnchor(shapeId, cardId, anchor);
  }, []);

  const onDiveUndoStroke = useCallback((shapeId: string) => {
    const s = live.current.state;
    const present = s.present();
    if (present.ink.some((sh) => sh.id === shapeId)) s.commitBoard({ ...present, ink: present.ink.filter((sh) => sh.id !== shapeId) });
  }, []);

  const diveMarkTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = diveMarkTimersRef.current;
    return () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
  }, []);

  /**
   * Leaving a card in Deep Dive: the strokes drawn on it go to the agent as one red-pen mark. The mark waits
   * `DIVE_MARK_SETTLE_MS` so the card's document is back at its board width and each stroke sits where the board shows it.
   */
  const onDiveMark = useCallback((cardId: string, shapeIds: readonly string[]) => {
    const ids = new Set(shapeIds);
    const timers = diveMarkTimersRef.current;
    const timer = setTimeout(() => {
      timers.delete(timer);
      const s = live.current.state;
      const present = s.present();
      if (!present.cards.some((c) => c.id === cardId)) return;
      const drawn = resolveBoardInk(present.ink, present.cards, anchorLayoutsRef.current, present.frames).ink.filter((sh) => ids.has(sh.id));
      if (drawn.length === 0) return;
      void s.client.postRegionMark(penMark(cardId, drawn)).then((markId) => {
        if (!markId) return;
        s.tagMarkInk(ids, markId);
        void s.refresh();
      });
    }, DIVE_MARK_SETTLE_MS);
    timers.add(timer);
  }, []);

  const onZoomIn = useCallback(() => {
    setInstantUi(false);
    glideCamera(zoomStep(flightBase(), live.current.viewport, 1));
  }, [flightBase, glideCamera]);

  const onZoomOut = useCallback(() => {
    setInstantUi(false);
    glideCamera(zoomStep(flightBase(), live.current.viewport, -1));
  }, [flightBase, glideCamera]);

  const onZoomReset = useCallback(() => {
    setInstantUi(false);
    glideCamera(resetZoom(flightBase(), live.current.viewport));
  }, [flightBase, glideCamera]);

  const onUndoBtn = useCallback(() => {
    setInstantUi(false);
    live.current.state.undo();
  }, []);

  const onRedoBtn = useCallback(() => {
    setInstantUi(false);
    live.current.state.redo();
  }, []);

  const onCloseDive = useCallback(() => setDiveId(null), []);
  /** Select a card and smoothly glide the viewport to frame it clear of open sidebars. */
  const focusCard = useCallback(
    (cardId: string) => {
      const card = live.current.state.present().cards.find((c) => c.id === cardId);
      if (!card) return;
      setEngaged(null);
      setInspectId(null);
      setSelectedNotes(NO_NOTES);
      setInkSelection(new Set());
      setSelectedFrame(null);
      setSelectedEdge(null);
      setSelection(new Set([cardId]));
      const r = rootRectRef.current;
      if (r.width > 0 && r.height > 0) glideCamera(fitBounds(card.frame, { w: r.width, h: r.height }, 72, 1, chromeInsetsRef.current));
    },
    [glideCamera],
  );
  focusCardRef.current = focusCard;

  /** Smoothly animate all cards into a clean horizontal tree layout with a critically damped spring, then commit once. */
  const tidyTree = useCallback(() => {
    void import("./engine/treeLayout").then(({ computeTreeLayout }) => {
      const s = live.current.state;
      const present = s.present();
      if (present.cards.length < 2) return;
      const targets = computeTreeLayout(present.cards, present.edges);
      const moved = present.cards.filter((c) => {
        const next = targets.get(c.id);
        return next !== undefined && (Math.abs(next.x - c.frame.x) > 1 || Math.abs(next.y - c.frame.y) > 1);
      });
      if (moved.length === 0) {
        showToast("Tree already tidy");
        return;
      }
      const nextCards = present.cards.map((c) => {
        const frame = targets.get(c.id);
        return frame ? { ...c, frame } : c;
      });
      const finish = (): void => {
        tidyAnimRef.current = null;
        s.commitBoard({ ...s.present(), cards: nextCards });
        const b = unionBounds(nextCards.map((c) => c.frame));
        const r = rootRectRef.current;
        if (b && r.width > 0 && r.height > 0) glideCamera(fitBounds(b, { w: r.width, h: r.height }, 80, 1, chromeInsetsRef.current), GLIDE_OMEGA_AUTO);
        showToast("Tidied into tree");
      };
      if (tidyAnimRef.current !== null) cancelAnimationFrame(tidyAnimRef.current);
      const reduced = prefersReducedMotion();
      if (reduced) {
        finish();
        return;
      }
      const entries = moved
        .map((c) => {
          const el = worldRef.current?.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(c.id)}"]`) ?? null;
          const to = targets.get(c.id);
          return el && to ? { el, fx: c.frame.x, fy: c.frame.y, tx: to.x, ty: to.y } : null;
        })
        .filter((e): e is NonNullable<typeof e> => e !== null);
      const start = performance.now();
      const tick = (now: number): void => {
        const t = Math.min(1, (now - start) / TIDY_SPRING_MS);
        const k = criticallyDampedGlide(t);
        for (const e of entries) {
          const x = e.fx + (e.tx - e.fx) * k;
          const y = e.fy + (e.ty - e.fy) * k;
          e.el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
        if (t >= 1) {
          finish();
          return;
        }
        tidyAnimRef.current = requestAnimationFrame(tick);
      };
      tidyAnimRef.current = requestAnimationFrame(tick);
    });
  }, [glideCamera, showToast]);
  tidyTreeRef.current = tidyTree;
  /** While Deep Dive is open, jump the hidden canvas camera immediately so the modal backdrop never re-blurs per frame. */
  const onNavigateDive = useCallback(
    (cardId: string) => {
      setDiveId(cardId);
      const card = live.current.state.present().cards.find((c) => c.id === cardId);
      if (!card) return;
      setEngaged(null);
      setInspectId(null);
      setSelectedNotes(NO_NOTES);
      setInkSelection(new Set());
      setSelectedFrame(null);
      setSelectedEdge(null);
      setSelection(new Set([cardId]));
      stopCameraMotion();
      const r = rootRectRef.current;
      if (r.width > 0 && r.height > 0) {
        applyCamera(snapCameraToDpr(fitBounds(card.frame, { w: r.width, h: r.height }, 72, 1, chromeInsetsRef.current), window.devicePixelRatio || 1), true);
      }
    },
    [applyCamera, stopCameraMotion],
  );
  const closeActivity = useCallback(() => setDrawer((d) => (d === "activity" ? null : d)), []);
  const closeTimeline = useCallback(() => setDrawer((d) => (d === "timeline" ? null : d)), []);
  const cardIdSet = useMemo(() => new Set(board.cards.map((c) => c.id)), [board.cards]);
  /** Restore from the Activity drawer: the board swaps in place, and the restore itself lands on top as a new snapshot. */
  const onRestoreSnapshot = useCallback(
    async (snapshot: BoardSnapshot) => {
      const restored = await live.current.state.restoreSnapshot(snapshot.sha);
      if (!restored) return showToast("Couldn’t restore that snapshot");
      setSelection(new Set());
      setInkSelection(new Set());
      setSelectedNotes(NO_NOTES);
      setSelectedFrame(null);
      setSelectedEdge(null);
      setEngaged(null);
      showToast(`Restored snapshot ${snapshot.shortSha}`);
    },
    [showToast],
  );
  const onResolveSelectedNote = useCallback(() => {
    const [key] = live.current.selectedNotes;
    const mark = key === undefined ? undefined : findNote(live.current.state.present().marks, key);
    setSelectedNotes(NO_NOTES);
    if (mark) onResolve(mark.id);
  }, [onResolve]);
  const onMinimapCamera = useCallback(
    (cam: Camera, commit: boolean) => {
      stopCameraMotion();
      applyCamera(cam, commit || "hold");
    },
    [applyCamera, stopCameraMotion],
  );

  // Where a drawer leaves no room beside it, the drawer and the popovers above the dock take turns: the newer one stays.
  const cramped = stageCramped(viewport.w, sidebarOpen && viewport.w > DRAWER_MAX_PX, drawer);
  const drawerRef = useRef(drawer);
  useLayoutEffect(() => {
    const drawerOpened = drawer !== drawerRef.current;
    drawerRef.current = drawer;
    if (!cramped || popover === null) return;
    if (drawerOpened) setPopover(null);
    else setDrawer(null);
  }, [cramped, drawer, popover]);
  /** The strip above the dock is free for the note tones, the hint and the welcome card. */
  const stageFree = popover === null && !cramped;

  const closeOverlay = useCallback(() => setOverlay(null), []);
  const onWelcome = useCallback(
    (action: WelcomeAction) => {
      if (action === "palette" || action === "shortcuts") setOverlay(action);
      else if (action === "note" || action === "pen") setToolFromPointer(action);
      else onAction(action);
    },
    [onAction, setToolFromPointer],
  );

  const runCommand = useCallback(
    (action: CommandAction) => {
      switch (action.kind) {
        case "fit":
          return fit();
        case "zoom-reset":
          return onZoomReset();
        case "search":
          return setPopover("search");
        case "shortcuts":
          return setOverlay("shortcuts");
        case "activity":
        case "timeline":
          return setDrawer(action.kind);
        case "tidy":
          return tidyTreeRef.current();
        case "feed":
          return nav?.onOpenFeed();
        case "sidebar":
          return nav?.onToggleSidebar();
        case "card":
          return focusCard(action.id);
        case "board":
          return nav?.onSelectBoard(action.id);
        case "palette": {
          const palette = PALETTES.find((p) => p === action.id);
          return palette && state.choosePalette(palette);
        }
      }
    },
    [fit, focusCard, nav, onZoomReset, state.choosePalette],
  );

  /** The connection pill: shown once trouble outlasts the grace, and a toast marks the recovery. */
  const link = connectionNotice(state.status, state.pendingWrites);
  const [linkShown, setLinkShown] = useState(false);
  const linkShownRef = useRef(false);
  const linkDown = link !== null;
  useEffect(() => {
    if (!linkDown) {
      if (linkShownRef.current) toasts.show({ text: "Back online", key: "connection" });
      linkShownRef.current = false;
      setLinkShown(false);
      return;
    }
    const timer = setTimeout(() => {
      linkShownRef.current = true;
      setLinkShown(true);
    }, CONNECTION_GRACE_MS);
    return () => clearTimeout(timer);
  }, [linkDown, toasts]);
  const notice = linkShown ? link : null;

  // The dock grows as tools are pinned, so whether the bottom row fits is measured, not guessed from the viewport.
  const appRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const app = appRef.current;
    if (!app) return;
    const parts = [".dock:not(.dock--tucked)", ".view-controls", ".palette-switcher"].map((sel) => app.querySelector<HTMLElement>(sel));
    const measure = (): void => {
      const [dock = 0, left = 0, right = 0] = parts.map((el) => el?.offsetWidth ?? 0);
      setStacked(bottomRowStacks(app.clientWidth, dock, left, right));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(app);
    for (const el of parts) if (el) ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [state.readonly]);

  // ── memoized derived render data ──────────────────────────────────────────
  const ranks = useMemo(() => stackRanks(board.cards), [board.cards]);
  const orderedCards = useMemo(() => orderCards(board.cards, board.edges), [board.cards, board.edges]);
  const openMarksByCard = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of board.marks) {
      if (m.status !== "open" || !m.cardId) continue;
      counts.set(m.cardId, (counts.get(m.cardId) ?? 0) + 1);
    }
    return counts;
  }, [board.marks]);
  const activeCardId = diveId ?? engaged ?? (selection.size === 1 ? ([...selection][0] ?? null) : null);
  const searchMatches = useMemo(() => (searchOpen ? filterCardIds(board.cards, searchQuery) : null), [board.cards, searchOpen, searchQuery]);
  const canHighlightTree =
    searchMatches === null && (tool === "select" || tool === "hand") && board.cards.length >= 2 && board.edges.length > 0;
  // Selected-card highlight stays steady across canvas scroll/pan/zoom; passive hover only lifts connected edges.
  const edgeFocusId = canHighlightTree ? (activeCardId ?? hoverCardId) : null;
  const branchFocusId = canHighlightTree ? activeCardId : null;
  const activeBranch = useMemo(
    () => (branchFocusId ? branchCardIds(board.cards, board.edges, branchFocusId) : null),
    [board.cards, board.edges, branchFocusId],
  );
  const dimOf = (cardId: string): "search" | "branch" | undefined => {
    if (searchMatches !== null) return searchMatches.has(cardId) ? undefined : "search";
    if (activeBranch !== null) return activeBranch.has(cardId) ? undefined : "branch";
    return undefined;
  };
  const onSearchChange = useCallback(
    (next: string) => {
      setSearchQuery(next);
      const hits = filterCardIds(live.current.state.present().cards, next);
      if (!hits || hits.size === 0) return;
      const frames = live.current.state.present().cards.filter((c) => hits.has(c.id)).map((c) => c.frame);
      const b = unionBounds(frames);
      const r = rootRectRef.current;
      if (b && r.width > 0 && r.height > 0) glideCamera(fitBounds(b, { w: r.width, h: r.height }, 72, 1, chromeInsetsRef.current), GLIDE_OMEGA_AUTO);
    },
    [glideCamera],
  );
  const onSearchSubmit = useCallback(() => {
    const present = live.current.state.present();
    const hits = filterCardIds(present.cards, searchQuery);
    const first = hits ? orderedCards.find((o) => hits.has(o.card.id))?.card : orderedCards[0]?.card;
    setPopover(null);
    setSearchQuery("");
    if (first) focusCard(first.id);
  }, [focusCard, orderedCards, searchQuery]);
  const onSearchClose = useCallback(() => {
    setPopover((p) => (p === "search" ? null : p));
    setSearchQuery("");
  }, []);
  const agentStates = useMemo(
    () => agentCardStates(board.cards, board.marks, state.agentWrites, board.ink, board.edges),
    [board.cards, board.marks, state.agentWrites, board.ink, board.edges],
  );
  const frames = useMemo(() => new Map(board.cards.map((c) => [c.id, c.frame])), [board.cards]);
  const selectedCards = useMemo(() => board.cards.filter((c) => selection.has(c.id)), [board.cards, selection]);
  const diveCard = useMemo(() => (diveId ? board.cards.find((c) => c.id === diveId) : undefined), [board.cards, diveId]);
  const selectedShapes = useMemo(() => anchored.ink.filter((s) => inkSelection.has(s.id) && !anchored.hiddenIds.has(s.id)), [anchored, inkSelection]);
  const hoverTargetIndex = useMemo(
    () => (tool === "arrow" || tool === "line" ? createSnapTargetIndex(snapTargets(resolvedBoard)) : null),
    [resolvedBoard, tool],
  );
  // Preload interactive on-demand chunks while idle so ⌘K, `/` search, and selection toolbar open instantaneously.
  useEffect(() => {
    if (!state.loaded) return;
    const warm = (): void => {
      void loadCommandPalette();
      void loadSelectionToolbar();
      void loadSearchBar();
    };
    const ric = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    if (ric) {
      const handle = ric(warm, { timeout: 1500 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(warm, 600);
    return () => clearTimeout(timer);
  }, [state.loaded]);
  // Large boards (20+ cards) hydrate offscreen iframes lazily with generous overscan (1.5× viewport on every side)
  // and keep them sticky once mounted so panning back and forth never flashes blank cards.
  const largeBoard = board.cards.length >= LARGE_BOARD_CARDS;
  const hydratedIdsRef = useRef<Set<string>>(new Set());
  const hydratedCards = useMemo(() => {
    if (!largeBoard) return null;
    const sticky = hydratedIdsRef.current;
    const padX = viewport.w * HYDRATE_OVERSCAN_RATIO;
    const padY = viewport.h * HYDRATE_OVERSCAN_RATIO;
    const view = normalizeRect(screenToWorld(camera, { x: -padX, y: -padY }), screenToWorld(camera, { x: viewport.w + padX, y: viewport.h + padY }));
    for (const c of board.cards) {
      if (sticky.has(c.id)) continue;
      if (c.id === diveId || c.id === engaged || c.id === inspectId || selection.has(c.id) || intersects(c.frame, view)) {
        sticky.add(c.id);
      }
    }
    return sticky;
  }, [largeBoard, board.cards, camera, viewport, diveId, engaged, inspectId, selection]);
  const closeDialog = useCallback(() => setPopover((p) => (p === "search" || p === "overflow" ? p : null)), []);
  const onMenuOpenChange = useCallback((open: boolean) => {
    setPopover((p) => {
      if (open) return "overflow";
      return p === "overflow" ? null : p;
    });
  }, []);

  /** Right-drag pans, so the native menu only opens inside text fields. */
  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (!isEditableTarget(e.target)) e.preventDefault();
  };

  const onDragOver = (e: ReactDragEvent<HTMLDivElement>): void => {
    if (e.dataTransfer.types.includes("Files")) e.preventDefault();
  };
  /** Images become image cards; MP4/WebM/MOV become video cards; `.md` / `.markdown` become Markdown cards and `.diff` / `.patch` diff cards. */
  const onDrop = (e: ReactDragEvent<HTMLDivElement>): void => {
    if (state.readonly) return;
    const files = imageFiles(e.dataTransfer.files);
    const videos = videoFiles(e.dataTransfer.files);
    const docs = [...e.dataTransfer.files].flatMap((file) => {
      const kind = docFileKind(file.name);
      return kind ? [{ file, kind }] : [];
    });
    if (files.length === 0 && videos.length === 0 && docs.length === 0) return;
    e.preventDefault();
    const at = screenToWorld(cameraRef.current, localPoint(e));
    files.forEach((f, i) => void insertImage(f, { x: at.x + i * 24, y: at.y + i * 24 }));
    videos.forEach((v, i) => void insertVideo(v.file, v.mimeType, { x: at.x + (files.length + i) * 24, y: at.y + (files.length + i) * 24 }));
    for (const { file, kind } of docs) void file.text().then((text) => placeDocCard(kind, text, file.name, at));
  };

  const effectiveTool: Tool = spaceHeld ? "hand" : tool;
  const primitives = board.primitives ?? NO_PRIMITIVES;
  const targets: TargetLookup = useMemo(
    () => targetLookup({ cards: board.cards, ink: anchored.ink, frames: board.frames, edges: board.edges, primitives }),
    [board.cards, anchored.ink, board.frames, board.edges, primitives],
  );
  const noteItems = useMemo(
    () =>
      board.marks.flatMap((mark) => {
        const at = notePosition(mark, targets);
        return at ? [{ mark, at }] : [];
      }),
    [board.marks, targets],
  );
  const agentFrames = useMemo(() => primitiveFrames(primitives), [primitives]);
  // An engaged card is being used, not arranged: no rig box or toolbar sits between the pointer and its content.
  const rigging = tool === "select" && !textDraft && engaged === null && (selectedCards.length > 0 || selectedShapes.length > 0);
  const rigBounds = rigging ? selectionBounds(selectedCards, selectedShapes) : null;
  const edgeSel = useMemo(() => (selectedEdge === null ? undefined : board.edges.find((e) => e.id === selectedEdge)), [board.edges, selectedEdge]);
  const edgeFrom = edgeSel && frames.get(edgeSel.from);
  const edgeTo = edgeSel && frames.get(edgeSel.to);
  const edgeMid = tool === "select" && edgeSel && edgeFrom && edgeTo ? edgeGeometry(edgeFrom, edgeTo, edgeSel).mid : null;
  const edgeToolbarAnchor = edgeMid && {
    x: edgeMid.x * camera.z + camera.x - EDGE_TOOLBAR_GAP_PX,
    y: edgeMid.y * camera.z + camera.y - EDGE_TOOLBAR_GAP_PX,
    w: EDGE_TOOLBAR_GAP_PX * 2,
    h: EDGE_TOOLBAR_GAP_PX * 2,
  };
  // The note being edited, or one note selected alone, gets the tone / resolve toolbar; several get tone and Delete.
  const loneNote = selection.size === 0 && inkSelection.size === 0 && selectedNotes.size === 1 ? [...selectedNotes][0] : undefined;
  const editingMark = editingNote === null ? undefined : findNote(board.marks, editingNote);
  const noteFound = editingMark ?? (tool === "select" && loneNote !== undefined ? findNote(board.marks, loneNote) : undefined);
  // Resolve and Delete act on the selection, so a note that is only being edited shows its tones alone.
  const noteActions = editingMark === undefined || loneNote === editingNote;
  const notesOnly = tool === "select" && selection.size === 0 && inkSelection.size === 0 && selectedNotes.size > 1;
  const notesBounds = notesOnly ? unionBounds(openNoteBoxes(board.marks, targets).flatMap((n) => (selectedNotes.has(n.key) ? [n.box] : []))) : null;
  const notesToolbarAnchor = notesBounds && {
    x: notesBounds.x * camera.z + camera.x,
    y: notesBounds.y * camera.z + camera.y,
    w: notesBounds.w * camera.z,
    h: notesBounds.h * camera.z,
  };
  const noteSel = noteFound?.note && noteFound.status !== "resolved" ? noteFound : undefined;
  const noteAt = noteSel ? notePosition(noteSel, targets) : null;
  const noteToolbarAnchor = noteAt && {
    x: noteAt.x * camera.z + camera.x,
    y: noteAt.y * camera.z + camera.y,
    w: noteSizeOf(noteSel?.note).w * camera.z,
    h: noteSizeOf(noteSel?.note).h * camera.z,
  };
  const toolbarAnchor = rigBounds && {
    x: rigBounds.x * camera.z + camera.x,
    y: rigBounds.y * camera.z + camera.y,
    w: rigBounds.w * camera.z,
    h: rigBounds.h * camera.z,
  };
  const frameSel = tool === "select" && selectedFrame !== null ? board.frames.find((f) => f.id === selectedFrame) : undefined;
  const frameToolbarAnchor = frameSel && {
    x: frameSel.x * camera.z + camera.x,
    y: (frameSel.y - FRAME_LABEL_H) * camera.z + camera.y,
    w: frameSel.w * camera.z,
    h: (frameSel.h + FRAME_LABEL_H) * camera.z,
  };
  const modeHint = inspectId !== null ? INSPECT_HINT : engaged !== null ? ENGAGED_HINT : null;
  const dockHint = modeHint ?? (rigActive ? (RIG_HINTS[rigActive] ?? RESIZE_HINT) : (TOOL_HINTS[tool] ?? null));
  const liveSnap = tool === "arrow" || tool === "line" || rigActive === "start" || rigActive === "end" || interacting ? snapHits : NO_HITS;
  const commandContext = useMemo<CommandContext | null>(
    () =>
      overlay === "palette"
        ? {
            readonly: state.readonly,
            mod: MOD_KEY,
            cards: orderedCards.map((o) => o.card),
            boards: nav?.boards ?? null,
            boardId,
            palettes: PALETTES.map((id) => ({ id, label: PALETTE_LABELS[id] })),
            palette: state.palette,
            run: runCommand,
          }
        : null,
    [boardId, nav, orderedCards, overlay, runCommand, state.palette, state.readonly],
  );
  /** Something sits in the strip above the dock (a popover, the note tones, or the hint). */
  const aboveDock = popover !== null || (stageFree && (tool === "note" || dockHint !== null));
  const welcome = state.loaded && overlay === null && stageFree && diveId === null && textDraft === null && (tool === "select" || tool === "hand") && isBoardEmpty(board);

  return (
    <div ref={appRef} className="app" data-readonly={state.readonly || undefined} data-stacked={stacked || undefined} data-popover={aboveDock || undefined}>
      <div
        ref={rootRef}
        className="canvas"
        data-tool={effectiveTool}
        data-space-pan={spaceHeld ? "true" : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onContextMenu={onContextMenu}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <div ref={worldRef} className="world" style={{ transform: cameraTransform(camera), "--z": camera.z } as CSSProperties}>
          <FrameLayer frames={board.frames} selected={selectedFrame} editing={editingFrame} z={camera.z} onRename={onRenameFrame} onDelete={onDeleteFrame} />
          <FrameLayer frames={agentFrames} selected={null} editing={null} z={camera.z} onRename={onRenameFrame} agent />
          <LineageLayer cards={board.cards} edges={board.edges} z={camera.z} selectedId={selectedEdge} focusCardId={edgeFocusId} />
          <div className="cards-layer" data-zoom-far={camera.z < ZOOM_FAR || undefined} data-large-board={largeBoard || undefined}>
            {board.cards.map((card) =>
              card.kind === "x-post" ? (
                <Suspense key={card.id} fallback={null}>
                  <XPostCard
                    card={card}
                    rank={ranks.get(card.id) ?? 0}
                    selected={selection.has(card.id)}
                    dimmed={dimOf(card.id)}
                    onExpand={setDiveId}
                    onContentHeight={onContentHeight}
                  />
                </Suspense>
              ) : card.kind === "image" ? (
                <ImageCard key={card.id} card={card} rank={ranks.get(card.id) ?? 0} selected={selection.has(card.id)} dimmed={dimOf(card.id)} />
              ) : card.kind === "trace" ? (
                <Suspense key={card.id} fallback={null}>
                  <TraceCard
                    card={card}
                    rank={ranks.get(card.id) ?? 0}
                    selected={selection.has(card.id)}
                    dimmed={dimOf(card.id)}
                    onExpand={setDiveId}
                    onContentHeight={onContentHeight}
                  />
                </Suspense>
              ) : (
                <ArtifactCard
                  key={card.id}
                  card={card}
                  rank={ranks.get(card.id) ?? 0}
                  selected={selection.has(card.id)}
                  engaged={engaged === card.id}
                  inspecting={inspectId === card.id}
                  dimmed={dimOf(card.id)}
                  hydrated={hydratedCards === null || hydratedCards.has(card.id)}
                  client={client}
                  onExpand={setDiveId}
                  onInspect={setInspectId}
                  onPicked={onPicked}
                  onFork={onFork}
                  onEscape={onCardEscape}
                  onPrompt={onCardPrompt}
                  onNotify={onNotify}
                  onContentHeight={onContentHeight}
                  onAnchorLayout={onAnchorLayout}
                />
              ),
            )}
            {agentStates.size > 0 && (
              <Suspense fallback={null}>
                <AgentWorkingLayer cards={board.cards} states={agentStates} ranks={ranks} palette={state.palette} />
              </Suspense>
            )}
          </div>
          <InkLayer ink={anchored.ink} marks={board.marks} targets={targets} cardFrames={frames} clippedIds={anchored.clippedIds} />
          <AgentInkLayer primitives={primitives} />
          <ActiveInkOverlay ref={activeInkRef} />
          <div className="notes-layer">
            {noteItems.map(({ mark: m, at }) => (
              <MarkNote
                key={m.clientKey ?? m.id}
                mark={m}
                at={at}
                autoFocus={focusMark === m.id}
                selected={selectedNotes.has(noteKey(m))}
                sendState={noteSendState(m, state.sentTexts.get(m.id))}
                onInput={onNoteInput}
                onCommit={onNoteCommit}
                onEditing={onNoteEditing}
                onResolve={onResolve}
                onCopyForAgent={onCopyForAgent}
                onSend={state.readonly ? undefined : onSendMark}
                onHeadPointerDown={onNoteHead}
                onResizePointerDown={onNoteResize}
              />
            ))}
            {textDraft && <TextDraftInput key={textDraft.key} at={textDraft} z={camera.z} onDone={onTextDone} />}
          </div>
          <SelectionOverlay ref={selectionRef} zoom={liveZoom} />
          <SnapOverlay hits={liveSnap} zoom={liveZoom} />
          <div className="rig-wrap">
            {rigging && (
              <RiggingBox ref={rigRef} cards={selectedCards} shapes={selectedShapes} zoom={liveZoom} onHandlePointerDown={onRigHandle} />
            )}
          </div>
        </div>
        <LaserOverlay ref={laserRef} />
      </div>
      <div className="rig-tb-host" hidden={state.readonly}>
        <Suspense fallback={null}>
          {toolbarAnchor && !editingMark && (
            <SelectionToolbar
              anchor={toolbarAnchor}
              viewport={viewport}
              interacting={interacting || rigActive !== null}
              cardCount={selectedCards.length}
              chromePx={selectedCards.length > 0 ? CARD_CHROME_PX * camera.z : 0}
              shapes={selectedShapes}
              onStyle={onStyle}
              onAlign={onAlign}
              onDistribute={onDistribute}
              onReorder={onReorder}
              onDuplicate={duplicateSelection}
              onDelete={deleteSelection}
              onRouting={onRouting}
              onArrowStyle={onArrowStyle}
            />
          )}
          {(!toolbarAnchor || editingMark) && noteToolbarAnchor && noteSel && (
            <SelectionToolbar
              anchor={noteToolbarAnchor}
              viewport={viewport}
              interacting={interacting}
              cardCount={0}
              shapes={NO_SHAPES}
              note={{ tone: noteSel.note?.tone ?? "default" }}
              onNoteTone={onNoteTonePick}
              onResolve={noteActions ? onResolveSelectedNote : undefined}
              onDelete={noteActions ? deleteSelection : undefined}
            />
          )}
          {!toolbarAnchor && !noteToolbarAnchor && notesToolbarAnchor && (
            <SelectionToolbar
              anchor={notesToolbarAnchor}
              viewport={viewport}
              interacting={interacting}
              cardCount={0}
              shapes={NO_SHAPES}
              note={{ tone: sharedNoteTone(board.marks, selectedNotes) }}
              onNoteTone={onNoteTonePick}
              onDelete={deleteSelection}
            />
          )}
          {!toolbarAnchor && !noteToolbarAnchor && !notesToolbarAnchor && edgeToolbarAnchor && edgeSel && (
            <SelectionToolbar
              anchor={edgeToolbarAnchor}
              viewport={viewport}
              interacting={interacting}
              cardCount={0}
              shapes={NO_SHAPES}
              edge={edgeSel}
              onEdgeLook={onEdgeLook}
              onDelete={deleteSelection}
            />
          )}
          {!toolbarAnchor && !noteToolbarAnchor && !notesToolbarAnchor && !edgeToolbarAnchor && frameToolbarAnchor && (
            <SelectionToolbar anchor={frameToolbarAnchor} viewport={viewport} interacting={interacting} cardCount={0} shapes={NO_SHAPES} frame onDelete={deleteSelection} />
          )}
        </Suspense>
      </div>

      <input
        ref={imageInputRef}
        className="visually-hidden"
        type="file"
        accept={IMAGE_ACCEPT}
        tabIndex={-1}
        aria-hidden="true"
        data-image-input=""
        onChange={(e) => {
          const files = imageFiles(e.currentTarget.files);
          const videos = videoFiles(e.currentTarget.files);
          e.currentTarget.value = "";
          for (const f of files) void insertImage(f);
          for (const v of videos) void insertVideo(v.file, v.mimeType);
        }}
      />
      {tool === "note" && stageFree && <NoteToneBar tone={noteTone} onTone={onNoteBarTone} />}
      {!state.readonly && unsubmittedMarks.length > 0 && (
        <button
          type="button"
          className="send-agent-btn"
          data-send-agent=""
          data-sending={sendingReview || undefined}
          disabled={sendingReview}
          aria-busy={sendingReview}
          title="Send open review notes to subscribed agents (Claude Channels, Codex, Grok Bot)"
          aria-label={`Send ${unsubmittedMarks.length} ${unsubmittedMarks.length === 1 ? "note" : "notes"} to agent`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => void onSubmitReview()}
        >
          <MorphIcon name={sendingReview ? "spinner" : "send"} names={["send", "spinner"]} size={14} />
          <span>{sendingReview ? "Sending…" : "Send to agent"}</span>
          <span className="send-agent-btn__count">
            {unsubmittedMarks.length}
          </span>
        </button>
      )}
      <button
        type="button"
        hidden={state.readonly}
        className="activity-toggle"
        data-activity-toggle=""
        title="Activity (⌘⇧H)"
        aria-label="Activity"
        aria-expanded={activityOpen}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setDrawer((d) => (d === "activity" ? null : "activity"))}
      >
        <Icon name="history" size={16} />
      </button>
      {!state.readonly && (
        <button
          type="button"
          className="activity-toggle timeline-toggle"
          data-timeline-toggle=""
          title="Agent timeline"
          aria-label="Agent timeline"
          aria-expanded={timelineOpen}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setDrawer((d) => (d === "timeline" ? null : "timeline"))}
        >
          <Icon name="timeline" size={16} />
        </button>
      )}
      <Suspense fallback={null}>
        <Presence show={timelineOpen && !state.readonly}>
          {(leaving) => <TraceTimeline client={state.client} rev={state.traceRev} cardIds={cardIdSet} onFocusCard={focusCard} onClose={closeTimeline} leaving={leaving} />}
        </Presence>
        <Presence show={activityOpen && !state.readonly}>
          {(leaving) => <ActivityDrawer client={state.client} seq={board.seq} revision={state.present()} onClose={closeActivity} onRestore={onRestoreSnapshot} leaving={leaving} />}
        </Presence>
      </Suspense>
      {!state.readonly && <CollapsibleDock tool={tool} onTool={setToolFromPointer} locked={toolLocked} onToggleLock={toggleLock} onAction={onAction} instant={instantUi} hint={stageFree ? dockHint : null} menuOpen={menuOpen} onMenuOpenChange={onMenuOpenChange} />}
      {dialog && !state.readonly && (
        <Suspense fallback={null}>
          <GenerateDialog key={dialog} mode={dialog} onClose={closeDialog} onPlace={placeDiagram} onMermaidCard={placeMermaidCard} onSend={onDialogSend} onEmbed={onDialogEmbed} />
        </Suspense>
      )}
      {notice && (
        <div className="conn-pill" role="status" data-tone={notice.tone} data-conn-pill="">
          <span className="conn-pill__dot" aria-hidden="true" />
          {notice.text}
        </div>
      )}
      {!state.loaded && <div className="board-loading" role="status" aria-label="Loading board" />}
      {welcome && (
        <Suspense fallback={null}>
          <BoardWelcome readonly={state.readonly} mod={MOD_KEY} onAction={onWelcome} />
        </Suspense>
      )}
      <ViewControls
        zoom={zoomLabel(camera)}
        zoomRef={zoomTextRef}
        instant={instantUi}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onZoomReset={onZoomReset}
        onFit={fit}
        onUndo={onUndoBtn}
        onRedo={onRedoBtn}
        canUndo={state.canUndo}
        canRedo={state.canRedo}
      />
      <Minimap
        ref={minimapRef}
        cards={board.cards}
        frames={board.frames}
        ink={anchored.ink}
        marks={board.marks}
        targets={targets}
        selection={selection}
        camera={camera}
        viewport={viewport}
        onCamera={onMinimapCamera}
        onGlide={glideCamera}
        onWheel={onMinimapWheel}
      />
      <PaletteSwitcher palette={state.palette} onPalette={state.choosePalette} status={state.status} />
      {searchOpen && (
        <Suspense fallback={null}>
          <SearchBar
            query={searchQuery}
            matchCount={searchMatches ? searchMatches.size : board.cards.length}
            totalCount={board.cards.length}
            onChange={onSearchChange}
            onSubmit={onSearchSubmit}
            onClose={onSearchClose}
          />
        </Suspense>
      )}
      {commandContext && (
        <Suspense fallback={null}>
          <BoardCommandPalette context={commandContext} onClose={closeOverlay} />
        </Suspense>
      )}
      <Suspense fallback={null}>
        <Presence show={overlay === "shortcuts"}>{(leaving) => <ShortcutsModal onClose={closeOverlay} leaving={leaving} />}</Presence>
      </Suspense>
      {diveCard && (
        <Suspense fallback={null}>
          <DeepDiveModal
            card={diveCard}
            ordered={orderedCards}
            openMarks={openMarksByCard}
            anchoredInk={board.ink}
            anchorLayout={anchorLayouts.get(diveCard.id)}
            palette={state.palette}
            client={client}
            onNavigate={onNavigateDive}
            onClose={onCloseDive}
            onStroke={onDiveStroke}
            onStrokeAnchor={onDiveStrokeAnchor}
            onUndoStroke={onDiveUndoStroke}
            onMark={onDiveMark}
            onPrompt={onCardPrompt}
            onNotify={onNotify}
            onReverted={onReverted}
          />
        </Suspense>
      )}
    </div>
  );
}
