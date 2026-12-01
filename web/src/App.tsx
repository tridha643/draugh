import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import { BayerBackground, type BayerBackgroundHandle } from "./components/BayerBackground";
import { CollapsibleDock, PaletteSwitcher, TOOL_KEYS, ViewControls } from "./components/CollapsibleDock";
import { DeepDiveModal } from "./components/DeepDiveModal";
import { FrameLayer } from "./components/FrameLayer";
import { GenerateDialog, type DialogMode } from "./components/GenerateDialog";
import { LaserOverlay, type LaserOverlayHandle } from "./components/LaserOverlay";
import type { OverflowAction } from "./components/OverflowMenu";
import { LineageLayer, SelectionOverlay, type SelectionOverlayHandle } from "./components/WorldOverlays";
import { arrowHead, lineagePath, noteAnchor, noteLeader, noteOffset } from "./engine/bindings";
import { applyWheel, cameraTransform, fitBounds, IDENTITY, panBy, resetZoom, screenToWorld, unionBounds, zoomLabel, zoomStep, type Camera, type Viewport } from "./engine/camera";
import { embedCardHtml, inkInRegion, normalizeEmbedUrl, regionMark, textToDiagramPrompt, wireframePrompt } from "./engine/generate";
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
  historyShortcut,
  lassoSelect,
  marqueeSelect,
  MIN_FRAME_SIZE,
  moveCards,
  moveFrame,
  normalizeRect,
  renameFrame,
  resizeCard,
  shapeBounds,
  snapMoveIndexed,
  SNAP_THRESHOLD_PX,
  stackRanks,
  type Corner,
  type Guide,
  type SnapIndex,
} from "./engine/interaction";
import { diagramToInk, type DiagramGraph } from "./engine/mermaid";
import { recognizeShape } from "./engine/shapeRecognizer";
import { ArtifactCard, LOD_ZOOM } from "./primitives/ArtifactCard";
import { ImageCard } from "./primitives/ImageCard";
import { ActiveInkOverlay, InkLayer, type ActiveInkOverlayHandle } from "./primitives/InkLayer";
import { MarkNote } from "./primitives/MarkNote";
import { parseXUrl, useXPasteIngest, XPostCard } from "./primitives/XPostCard";
import type { Board, Bounds, Card, Edge, Frame, ImageContent, InkPoint, InkShape, Mark, Point, RoughKind, Tool } from "./types";
import { useBoardState } from "./useBoardState";

interface DragCardBinding {
  readonly id: string;
  readonly el: HTMLElement;
  readonly base: Frame;
}

interface DragNoteBinding {
  readonly mark: Mark;
  readonly el: HTMLElement | null;
  readonly leaderEl: SVGLineElement | null;
  readonly cardBase: Frame;
}

interface DragEdgeBinding {
  readonly edge: Edge;
  readonly fromMoved: boolean;
  readonly toMoved: boolean;
  readonly fromBase: Frame;
  readonly toBase: Frame;
  readonly shaftEl: SVGPathElement | null;
  readonly arrowEl: SVGPathElement | null;
}

interface MoveSession {
  readonly base: Board;
  readonly movingBounds: Bounds;
  readonly snapIndex: SnapIndex;
  readonly cards: DragCardBinding[];
  readonly notes: DragNoteBinding[];
  readonly edges: DragEdgeBinding[];
}

type Gesture =
  | { kind: "pan"; last: Point }
  | {
      kind: "move";
      ids: ReadonlySet<string>;
      origin: Point;
      moved: boolean;
      session: MoveSession | null;
      lastDx: number;
      lastDy: number;
      lastGuides: readonly Guide[];
    }
  | { kind: "resize"; id: string; corner: Corner; origin: Point; base: Board; result: Board | null }
  | { kind: "marquee"; origin: Point; base: ReadonlySet<string> }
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
    }
  | { kind: "erase"; result: Board }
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
    }
  | { kind: "lasso"; points: Point[] }
  | { kind: "laser" };

type TextDraft = { readonly x: number; readonly y: number };

const PEN_PX = 5;
const TEXT_PX = 24;
const ERASE_PX = 8;
const DRAG_SLOP_PX = 3;
const DOUBLE_TAP_MS = 350;
const CAMERA_SETTLE_MS = 120;
const SHAPE_TOOLS: Partial<Record<Tool, RoughKind>> = { rect: "rect", diamond: "diamond", oval: "ellipse", line: "line", arrow: "arrow" };
/** Without tool lock (Q) these hand back to Select after one shape; pen, erase, laser, bucket and lasso stay armed. */
const AUTO_SELECT: ReadonlySet<Tool> = new Set(["rect", "diamond", "oval", "line", "arrow", "text", "note", "frame", "autoshape"]);
const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif";
const IMAGE_MAX_PX = 480;
const TOAST_MS = 2600;

const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
const newSeed = (): number => Math.floor(Math.random() * 2 ** 31);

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

const NOTE_BOX = { w: 240, h: 72 };

function boardBounds(board: Board): Bounds | null {
  const frames = new Map(board.cards.map((c) => [c.id, c.frame]));
  const notes = board.marks.flatMap((m) => {
    const frame = frames.get(m.cardId);
    return frame && m.note && m.status !== "resolved" ? [{ ...noteAnchor(frame, m.note), ...NOTE_BOX }] : [];
  });
  return unionBounds([...board.cards.map((c) => c.frame), ...board.ink.map(shapeBounds), ...notes]);
}

function nextMarkLabel(marks: readonly Mark[]): string {
  const n = marks.reduce((max, m) => Math.max(max, Number(/\d+/.exec(m.label)?.[0] ?? 0)), 0);
  return `#m${n + 1}`;
}

function nearestCard(cards: readonly Card[], p: Point): Card | null {
  let best: Card | null = null;
  let bestD = Infinity;
  for (const c of cards) {
    const d = Math.hypot(c.frame.x + c.frame.w / 2 - p.x, c.frame.y + c.frame.h / 2 - p.y);
    if (d < bestD) [best, bestD] = [c, d];
  }
  return best;
}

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

function materializeDraw(g: Extract<Gesture, { kind: "draw" }>): InkShape {
  if (g.drawKind === "stroke") {
    return { id: g.id, seed: g.seed, kind: "stroke", size: g.size, points: g.points };
  }
  return { id: g.id, seed: g.seed, kind: g.drawKind, x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, fill: g.fill };
}

function TextDraftInput({ at, z, onDone }: { at: TextDraft; z: number; onDone: (text: string) => void }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      ref={ref}
      className="ink-text-draft"
      style={{ transform: `translate3d(${at.x}px, ${at.y}px, 0)`, fontSize: TEXT_PX / z }}
      contentEditable="plaintext-only"
      role="textbox"
      aria-label="Handwritten text"
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={(e) => onDone(e.currentTarget.textContent?.trim() ?? "")}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) e.currentTarget.blur();
      }}
    />
  );
}

export function App(): ReactElement {
  const rootRef = useRef<HTMLDivElement>(null);
  const rootRectRef = useRef<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const worldRef = useRef<HTMLDivElement>(null);
  const bayerRef = useRef<BayerBackgroundHandle>(null);
  const activeInkRef = useRef<ActiveInkOverlayHandle>(null);
  const selectionRef = useRef<SelectionOverlayHandle>(null);
  const laserRef = useRef<LaserOverlayHandle>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const zoomTextRef = useRef<HTMLButtonElement>(null);

  const [viewport, setViewport] = useState<Viewport>(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [camera, setCameraState] = useState<Camera>(IDENTITY);
  const cameraRef = useRef<Camera>(IDENTITY);
  const cameraSettleRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [tool, setToolState] = useState<Tool>("select");
  const [instantUi, setInstantUi] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [engaged, setEngaged] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [diveId, setDiveId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [focusMark, setFocusMark] = useState<string | null>(null);
  const [toolLocked, setToolLocked] = useState(false);
  const [inkSelection, setInkSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedFrame, setSelectedFrame] = useState<string | null>(null);
  const [editingFrame, setEditingFrame] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogMode | null>(null);
  const [toast, setToast] = useState<{ readonly id: number; readonly text: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gestureRef = useRef<Gesture | null>(null);

  const setToolFromPointer = useCallback((next: Tool) => {
    setInstantUi(false);
    setToolState(next);
  }, []);

  const setToolFromKeyboard = useCallback((next: Tool) => {
    setInstantUi(true);
    setToolState(next);
  }, []);

  const flushCameraDom = useCallback((cam: Camera) => {
    const world = worldRef.current;
    if (world) world.style.transform = cameraTransform(cam);
    bayerRef.current?.syncCamera(cam);
    const zBtn = zoomTextRef.current;
    if (zBtn) zBtn.textContent = zoomLabel(cam);
  }, []);

  /**
   * Zero-React-re-render camera fast path for pan & zoom:
   * - Continuous gestures write `world.style.transform`, GPU Bayer texture offset, and zoom readout on rAF,
   *   then commit React state once after idle so hairline strokes & LOD stay crisp without per-frame re-renders.
   * - Discrete actions (fit, keyboard/button zoom) update DOM and commit immediately.
   */
  const applyCamera = useCallback(
    (next: Camera, immediateCommit: boolean) => {
      cameraRef.current = next;
      flushCameraDom(next);
      if (immediateCommit) {
        if (cameraSettleRef.current !== null) {
          clearTimeout(cameraSettleRef.current);
          cameraSettleRef.current = null;
        }
        setCameraState(next);
        return;
      }
      if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
      cameraSettleRef.current = setTimeout(() => {
        cameraSettleRef.current = null;
        setCameraState(cameraRef.current);
      }, CAMERA_SETTLE_MS);
    },
    [flushCameraDom],
  );

  useEffect(
    () => () => {
      if (cameraSettleRef.current !== null) clearTimeout(cameraSettleRef.current);
    },
    [],
  );

  const fitTo = useCallback(
    (b: Board) => {
      const bounds = boardBounds(b);
      const r = rootRectRef.current;
      if (bounds && r.width > 0 && r.height > 0) applyCamera(fitBounds(bounds, { w: r.width, h: r.height }), true);
    },
    [applyCamera],
  );

  const state = useBoardState(fitTo);
  const { board, client } = state;
  const live = useRef({ tool, spaceHeld, selection, engaged, state, viewport, toolLocked, inkSelection, selectedFrame });
  live.current = { tool, spaceHeld, selection, engaged, state, viewport, toolLocked, inkSelection, selectedFrame };

  const showToast = useCallback((text: string) => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text });
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    },
    [],
  );

  /** Hand the tool back to Select after a one-shot creation unless tool lock (Q) is on. */
  const afterCreate = useCallback(() => {
    const { tool: current, toolLocked: locked } = live.current;
    if (!locked && AUTO_SELECT.has(current)) setToolFromPointer("select");
  }, [setToolFromPointer]);

  const viewportWorld = useCallback((): Bounds => {
    const r = rootRectRef.current;
    return normalizeRect(screenToWorld(cameraRef.current, { x: 0, y: 0 }), screenToWorld(cameraRef.current, { x: r.width, y: r.height }));
  }, []);

  const viewCenter = useCallback((): Point => {
    const v = viewportWorld();
    return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
  }, [viewportWorld]);

  const deleteSelection = useCallback((): boolean => {
    const { selectedFrame: frameId, inkSelection: inkIds, state: s } = live.current;
    const present = s.present();
    let next = frameId ? deleteFrame(present, frameId) : present;
    if (inkIds.size > 0) next = deleteInk(next, inkIds);
    if (next === present) return false;
    s.commitBoard(next);
    setSelectedFrame(null);
    setInkSelection(new Set());
    return true;
  }, []);

  const openImagePicker = useCallback(() => imageInputRef.current?.click(), []);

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
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const r = rootRectRef.current;
      const input = { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, x: e.clientX - r.left, y: e.clientY - r.top };
      applyCamera(applyWheel(cameraRef.current, input), false);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", syncRect);
    return () => {
      ro.disconnect();
      root.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", syncRect);
    };
  }, [applyCamera]);

  const fit = useCallback(() => fitTo(live.current.state.present()), [fitTo]);

  useEffect(() => {
    if (diveId) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isEditableTarget(e.target)) return;
      const h = historyShortcut(e);
      if (h) {
        e.preventDefault();
        setInstantUi(true);
        live.current.state[h]();
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        const vp = { w: rootRectRef.current.width, h: rootRectRef.current.height };
        const zoom = e.key === "=" || e.key === "+" ? 1 : e.key === "-" ? -1 : e.key === "0" ? 0 : null;
        if (zoom === null) return;
        e.preventDefault();
        applyCamera(zoom === 0 ? resetZoom(cameraRef.current, vp) : zoomStep(cameraRef.current, vp, zoom), true);
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }
      if (e.shiftKey && e.code === "Digit1") return fit();
      if (e.key === "Escape") {
        setEngaged(null);
        setSelection(new Set());
        setInkSelection(new Set());
        setSelectedFrame(null);
        setToolFromKeyboard("select");
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && deleteSelection()) {
        e.preventDefault();
        return;
      }
      if (e.altKey) return;
      if (e.shiftKey) {
        if (e.code === "KeyX") setToolFromKeyboard("autoshape");
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "q") {
        setInstantUi(true);
        setToolLocked((v) => !v);
        return;
      }
      if (key === "9") return openImagePicker();
      const next = TOOL_KEYS.get(key);
      if (next) setToolFromKeyboard(next);
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [applyCamera, deleteSelection, diveId, fit, openImagePicker, setToolFromKeyboard]);

  const addLocalCard = useCallback((card: Card) => {
    const s = live.current.state;
    const present = s.present();
    s.commitBoard(bringToFront({ ...present, cards: [...present.cards, card] }, new Set([card.id])));
  }, []);

  const ingestXUrl = useCallback(
    (url: string) => {
      const s = live.current.state;
      if (client.online) {
        void client.ingestX(url).then((ok) => {
          if (ok && s.status !== "live") void s.reload();
        });
        return;
      }
      const center = viewCenter();
      addLocalCard({ id: newId("x-pending"), kind: "x-post", title: url, rev: 1, order: "", frame: { x: center.x - 200, y: center.y - 100, w: 400, h: 200 } });
    },
    [addLocalCard, client, viewCenter],
  );

  useXPasteIngest(ingestXUrl);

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
      addLocalCard({ id, kind: "image", title, rev: 1, order: "", frame, image });
      if (uploaded && (await client.createCard(id, { kind: "image", title, content: JSON.stringify(image), frame }))) await live.current.state.refresh();
    },
    [addLocalCard, client, viewCenter],
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      if (isEditableTarget(e.target)) return;
      const files = imageFiles(e.clipboardData?.files);
      if (files.length === 0) return;
      e.preventDefault();
      for (const f of files) void insertImage(f);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [insertImage]);

  // ── overflow: embed, diagrams, wireframe ─────────────────────────────────
  const embedUrl = useCallback(
    async (raw: string) => {
      const xUrl = parseXUrl(raw);
      if (xUrl) return ingestXUrl(xUrl);
      const url = normalizeEmbedUrl(raw);
      if (!url) return;
      const z = cameraRef.current.z;
      const c = viewCenter();
      const frame = { x: c.x - 210 / z, y: c.y - 80 / z, w: 420 / z, h: 160 / z };
      const title = new URL(url).hostname;
      const html = embedCardHtml(url);
      const id = newId("embed");
      if (!client.online) {
        addLocalCard({ id, kind: "html", title, rev: 1, order: "", frame, srcdoc: html });
        return;
      }
      const ok = await client.createCard(id, { kind: "html", title, content: html, frame });
      showToast(ok ? `Embedded ${title}` : "Embed was rejected");
      if (ok) await live.current.state.refresh();
    },
    [addLocalCard, client, ingestXUrl, showToast, viewCenter],
  );

  const placeDiagram = useCallback(
    (graph: DiagramGraph) => {
      const s = live.current.state;
      const present = s.present();
      const ink = diagramToInk(graph, viewCenter(), { id: () => newId("ink"), seed: newSeed }, 1 / cameraRef.current.z);
      s.commitBoard({ ...present, ink: [...present.ink, ...ink] });
      showToast(`Placed ${graph.nodes.length} nodes · ${graph.edges.length} edges`);
    },
    [showToast, viewCenter],
  );

  const sendTextToDiagram = useCallback(
    async (prompt: string) => {
      const id = await client.postRegionMark(regionMark(textToDiagramPrompt(prompt), viewportWorld(), null, []));
      showToast(id ? `Sent diagram request to agent (#${id})` : "Offline — diagram request not sent");
    },
    [client, showToast, viewportWorld],
  );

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
          return setDialog(action);
        case "wireframe":
          return void sendWireframe();
        default:
          return setToolFromPointer(action);
      }
    },
    [openImagePicker, sendWireframe, setToolFromPointer],
  );

  const toggleLock = useCallback(() => {
    setInstantUi(false);
    setToolLocked((v) => !v);
  }, []);

  const onRenameFrame = useCallback((id: string, name: string) => {
    setEditingFrame(null);
    const s = live.current.state;
    s.commitBoard(renameFrame(s.present(), id, name));
  }, []);

  // ── pointer gestures ──────────────────────────────────────────────────────
  const localPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = rootRectRef.current;
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const begin = (g: Gesture | null): void => {
    gestureRef.current = g;
    const root = rootRef.current;
    if (root) {
      if (g) root.dataset.gesture = g.kind;
      else delete root.dataset.gesture;
    }
    state.draggingRef.current = g?.kind === "move" ? g.ids : g?.kind === "resize" ? new Set([g.id]) : new Set();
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

  const createMoveSession = (ids: ReadonlySet<string>): MoveSession | null => {
    const world = worldRef.current;
    if (!world) return null;
    const base = bringToFront(state.present(), ids);
    const movingFrames: Frame[] = [];
    const targetFrames: Frame[] = [];
    const frameMap = new Map<string, Frame>();
    for (const c of base.cards) {
      frameMap.set(c.id, c.frame);
      if (ids.has(c.id)) movingFrames.push(c.frame);
      else targetFrames.push(c.frame);
    }
    const movingBounds = unionBounds(movingFrames);
    if (!movingBounds) return null;

    const raisedRanks = stackRanks(base.cards);
    const cardBindings: DragCardBinding[] = [];
    for (const c of base.cards) {
      if (!ids.has(c.id)) continue;
      const el = world.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(c.id)}"]`);
      if (!el) continue;
      const r = raisedRanks.get(c.id);
      if (r !== undefined) el.style.zIndex = String(r);
      el.style.willChange = "transform";
      cardBindings.push({ id: c.id, el, base: c.frame });
    }

    const noteBindings: DragNoteBinding[] = [];
    for (const m of base.marks) {
      if (!m.note || m.status === "resolved" || !ids.has(m.cardId)) continue;
      const cardBase = frameMap.get(m.cardId);
      if (!cardBase) continue;
      const el = world.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(m.id)}"]`);
      const leaderEl = world.querySelector<SVGLineElement>(`line[data-leader-mark="${CSS.escape(m.id)}"]`);
      noteBindings.push({ mark: m, el, leaderEl, cardBase });
    }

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
      });
    }

    return {
      base,
      movingBounds,
      snapIndex: createSnapIndex(targetFrames),
      cards: cardBindings,
      notes: noteBindings,
      edges: edgeBindings,
    };
  };

  const flushDragDom = (session: MoveSession, dx: number, dy: number, guides: readonly Guide[]): void => {
    const z = cameraRef.current.z;

    for (let i = 0; i < session.cards.length; i++) {
      const c = session.cards[i];
      if (c) c.el.style.transform = `translate3d(${c.base.x + dx}px, ${c.base.y + dy}px, 0)`;
    }
    for (let i = 0; i < session.notes.length; i++) {
      const n = session.notes[i];
      if (!n || !n.mark.note) continue;
      const movedFrame: Frame = { x: n.cardBase.x + dx, y: n.cardBase.y + dy, w: n.cardBase.w, h: n.cardBase.h };
      const at = noteAnchor(movedFrame, n.mark.note);
      if (n.el) n.el.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
      if (n.leaderEl) {
        const { from, to } = noteLeader(movedFrame, n.mark.note);
        n.leaderEl.setAttribute("x1", String(from.x));
        n.leaderEl.setAttribute("y1", String(from.y));
        n.leaderEl.setAttribute("x2", String(to.x));
        n.leaderEl.setAttribute("y2", String(to.y + 14));
      }
    }
    if (session.edges.length > 0) {
      const headSize = 7 / z;
      for (let i = 0; i < session.edges.length; i++) {
        const e = session.edges[i];
        if (!e) continue;
        const a: Frame = e.fromMoved ? { x: e.fromBase.x + dx, y: e.fromBase.y + dy, w: e.fromBase.w, h: e.fromBase.h } : e.fromBase;
        const b: Frame = e.toMoved ? { x: e.toBase.x + dx, y: e.toBase.y + dy, w: e.toBase.w, h: e.toBase.h } : e.toBase;
        const path = lineagePath(a, b);
        if (e.shaftEl) e.shaftEl.setAttribute("d", path.d);
        if (e.arrowEl) e.arrowEl.setAttribute("d", arrowHead(path.end, path.c2, headSize));
      }
    }
    selectionRef.current?.setDragOffset(dx, dy, true);
    selectionRef.current?.setGuides(guides);
  };

  /** Frame drag: frame, grouped cards and grouped ink move by DOM transform only; one commit on pointerup. */
  const dragFrame = (g: Extract<Gesture, { kind: "frame-move" }>, world: Point): void => {
    const dx = world.x - g.origin.x;
    const dy = world.y - g.origin.y;
    if (!g.moved && Math.hypot(dx, dy) * cameraRef.current.z < DRAG_SLOP_PX) return;
    if (!g.moved) {
      g.moved = true;
      const inside = frameContents(g.base, g.frameBase);
      const ids = new Set(inside.cards);
      const worldEl = worldRef.current;
      g.session = ids.size > 0 ? createMoveSession(ids) : null;
      g.frameEl = worldEl?.querySelector<HTMLElement>(`.canvas-frame[data-frame-id="${CSS.escape(g.id)}"]`) ?? null;
      g.inkEls = inside.ink.flatMap((id) => {
        const el = worldEl?.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`);
        return el ? [el] : [];
      });
      state.draggingRef.current = ids;
    }
    g.dx = dx;
    g.dy = dy;
    if (g.frameEl) g.frameEl.style.transform = `translate3d(${g.frameBase.x + dx}px, ${g.frameBase.y + dy}px, 0)`;
    for (const el of g.inkEls) el.style.transform = `translate(${dx}px, ${dy}px)`;
    if (g.session) flushDragDom(g.session, dx, dy, []);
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
    if (selection.size > 0) setSelection(new Set());
    if (inkSelection.size > 0) setInkSelection(new Set());
    begin({ kind: "frame-move", id, origin: world, base: present, frameBase: frame, moved: false, dx: 0, dy: 0, session: null, frameEl: null, inkEls: [] });
  };

  const startSelect = (e: ReactPointerEvent, world: Point): void => {
    const target = e.target instanceof Element ? e.target : null;
    const handle = target?.closest<SVGElement>("[data-handle]");
    if (handle?.dataset.cardId) {
      const id = handle.dataset.cardId;
      begin({ kind: "resize", id, corner: handle.dataset.handle as Corner, origin: world, base: bringToFront(state.present(), new Set([id])), result: null });
      return;
    }
    const frameId = target?.closest<HTMLElement>("[data-frame-label]")?.dataset.frameLabel;
    if (frameId) return startFrameDrag(e, frameId, world);
    if (selectedFrame !== null) setSelectedFrame(null);
    if (!e.shiftKey && inkSelection.size > 0) setInkSelection(new Set());
    const id = target?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
    if (id && isDoubleTap(id)) {
      // Double-click engages a live artifact so its iframe receives pointer events until Esc / click away.
      const kind = board.cards.find((c) => c.id === id)?.kind;
      if (kind !== "x-post" && kind !== "image") setEngaged(id);
      return;
    }
    if (id) {
      if (e.shiftKey && selection.has(id)) {
        setSelection(new Set([...selection].filter((s) => s !== id)));
        return;
      }
      const ids = selection.has(id) ? selection : new Set(e.shiftKey ? [...selection, id] : [id]);
      if (!sameSet(selection, ids)) setSelection(ids);
      if (engaged !== id) setEngaged(null);
      begin({ kind: "move", ids, origin: world, moved: false, session: null, lastDx: 0, lastDy: 0, lastGuides: [] });
      return;
    }
    if (engaged !== null) setEngaged(null);
    const base = e.shiftKey ? selection : new Set<string>();
    if (!sameSet(selection, base)) setSelection(base);
    begin({ kind: "marquee", origin: world, base });
  };

  const startNote = (world: Point): void => {
    const present = state.present();
    const card = cardAt(present.cards, world) ?? nearestCard(present.cards, world);
    if (!card) return;
    const mark: Mark = { id: newId("local"), label: nextMarkLabel(present.marks), cardId: card.id, status: "open", note: { text: "", ...noteOffset(card.frame, world) } };
    state.commitBoard({ ...present, marks: [...present.marks, mark] });
    setFocusMark(mark.id);
    afterCreate();
  };

  const startDraw = (e: ReactPointerEvent, world: Point): void => {
    const rough = SHAPE_TOOLS[tool];
    const g: Extract<Gesture, { kind: "draw" }> = {
      kind: "draw",
      id: newId("ink"),
      seed: newSeed(),
      drawKind: rough ?? "stroke",
      recognize: tool === "autoshape",
      size: PEN_PX / cameraRef.current.z,
      points: rough ? [] : [[world.x, world.y, e.pointerType === "pen" ? e.pressure : 0.5]],
      x1: world.x,
      y1: world.y,
      x2: world.x,
      y2: world.y,
      fill: Boolean(rough && e.altKey && (rough === "rect" || rough === "ellipse" || rough === "diamond")),
    };
    activeInkRef.current?.setDraft(materializeDraw(g));
    begin(g);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button === 2 || diveId) return;
    const screen = localPoint(e);
    const world = screenToWorld(cameraRef.current, screen);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (e.button === 1 || spaceHeld || tool === "hand") {
      e.preventDefault();
      begin({ kind: "pan", last: screen });
      return;
    }
    if (tool === "select") return startSelect(e, world);
    if (tool === "note") return startNote(world);
    if (tool === "text") {
      e.preventDefault();
      setTextDraft(world);
      return;
    }
    if (tool === "erase") {
      const result = eraseAt(state.present(), world, ERASE_PX / cameraRef.current.z);
      state.setDraft(result);
      begin({ kind: "erase", result });
      return;
    }
    if (tool === "bucket") {
      const present = state.present();
      state.commitBoard(bucketFill(present, world));
      return;
    }
    if (tool === "laser") {
      laserRef.current?.push(screen.x, screen.y);
      begin({ kind: "laser" });
      return;
    }
    if (tool === "lasso") {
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

  const dragMove = (g: Extract<Gesture, { kind: "move" }>, world: Point): void => {
    const dx = world.x - g.origin.x;
    const dy = world.y - g.origin.y;
    const z = cameraRef.current.z;
    if (!g.moved && Math.hypot(dx, dy) * z < DRAG_SLOP_PX) return;
    if (!g.moved) {
      g.moved = true;
      g.session = createMoveSession(g.ids);
    }
    const session = g.session;
    if (!session) return;
    const m = session.movingBounds;
    const snap = snapMoveIndexed({ x: m.x + dx, y: m.y + dy, w: m.w, h: m.h }, session.snapIndex, SNAP_THRESHOLD_PX / z);
    g.lastDx = dx + snap.dx;
    g.lastDy = dy + snap.dy;
    g.lastGuides = snap.guides;
    flushDragDom(session, g.lastDx, g.lastDy, g.lastGuides);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const g = gestureRef.current;
    if (!g) return;
    const screen = localPoint(e);
    if (g.kind === "pan") {
      applyCamera(panBy(cameraRef.current, screen.x - g.last.x, screen.y - g.last.y), false);
      g.last = screen;
      return;
    }
    if (g.kind === "laser") {
      laserRef.current?.push(screen.x, screen.y);
      return;
    }
    const world = screenToWorld(cameraRef.current, screen);
    switch (g.kind) {
      case "move":
        return dragMove(g, world);
      case "frame-move":
        return dragFrame(g, world);
      case "frame-draw":
        selectionRef.current?.setFramePreview(normalizeRect(g.origin, world));
        return;
      case "lasso":
        g.points.push(world);
        selectionRef.current?.setLasso(g.points);
        return;
      case "resize":
        g.result = resizeCard(g.base, g.id, g.corner, world.x - g.origin.x, world.y - g.origin.y);
        state.setDraft(g.result);
        return;
      case "marquee": {
        const rect = normalizeRect(g.origin, world);
        selectionRef.current?.setMarquee(rect);
        const nextSel = new Set([...g.base, ...marqueeSelect(board.cards, rect)]);
        if (!sameSet(live.current.selection, nextSel)) setSelection(nextSel);
        return;
      }
      case "draw": {
        if (g.drawKind === "stroke") {
          g.points.push([world.x, world.y, e.pointerType === "pen" ? e.pressure : 0.5]);
        } else {
          g.x2 = world.x;
          g.y2 = world.y;
        }
        activeInkRef.current?.setDraft(materializeDraw(g));
        return;
      }
      case "erase":
        g.result = eraseAt(g.result, world, ERASE_PX / cameraRef.current.z);
        state.setDraft(g.result);
        return;
    }
  };

  const finishDraw = (shape: InkShape): void => {
    activeInkRef.current?.setDraft(null);
    if (!isShapeBigEnough(shape, cameraRef.current.z)) return;
    const present = state.present();
    const b = shapeBounds(shape);
    const target = cardAt(present.cards, { x: b.x + b.w / 2, y: b.y + b.h / 2 }) ?? cardAt(present.cards, { x: b.x, y: b.y });
    const placed: InkShape = target ? { ...shape, cardId: target.id } : shape;
    state.commitBoard({ ...present, ink: [...present.ink, placed] });
    state.queueInk(placed);
    afterCreate();
  };

  const finishFrameMove = (g: Extract<Gesture, { kind: "frame-move" }>): void => {
    if (!g.moved) return;
    for (const el of g.inkEls) el.style.transform = "";
    if (g.session) for (const c of g.session.cards) c.el.style.willChange = "";
    selectionRef.current?.setDragOffset(0, 0, false);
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
    const hit = lassoSelect(state.present(), g.points);
    setSelection(new Set(hit.cards));
    setInkSelection(new Set(hit.ink));
  };

  const finalizeDraw = (g: Extract<Gesture, { kind: "draw" }>): InkShape => {
    const recognized = g.recognize ? recognizeShape(g.points) : null;
    if (recognized) return { id: g.id, seed: g.seed, ...recognized };
    if (g.drawKind === "stroke") return { id: g.id, seed: g.seed, kind: "stroke", size: g.size, points: g.points.slice() };
    return { id: g.id, seed: g.seed, kind: g.drawKind, x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, fill: g.fill };
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const g = gestureRef.current;
    if (!g) return;
    begin(null);
    if (g.kind === "frame-move") return finishFrameMove(g);
    if (g.kind === "frame-draw") return finishFrameDraw(g, screenToWorld(cameraRef.current, localPoint(e)));
    if (g.kind === "lasso") return finishLasso(g);
    if (g.kind === "laser") return;
    if (g.kind === "pan") {
      applyCamera(cameraRef.current, true);
      return;
    }
    if (g.kind === "move") {
      if (g.session) {
        for (const c of g.session.cards) c.el.style.willChange = "";
      }
      selectionRef.current?.setDragOffset(0, 0, false);
      selectionRef.current?.setGuides([]);
      const nextBoard = g.moved && g.session ? moveCards(g.session.base, g.ids, g.lastDx, g.lastDy) : bringToFront(state.present(), g.ids);
      state.commitBoard(nextBoard);
    }
    if (g.kind === "resize" && g.result) {
      state.commitBoard(g.result);
      state.setDraft(null);
    }
    if (g.kind === "erase") {
      state.commitBoard(g.result);
      state.setDraft(null);
    }
    if (g.kind === "marquee") selectionRef.current?.setMarquee(null);
    if (g.kind === "draw") finishDraw(finalizeDraw(g));
  };

  // ── marks & text ──────────────────────────────────────────────────────────
  const onNoteText = useCallback((id: string, text: string) => {
    const s = live.current.state;
    const present = s.present();
    const mark = present.marks.find((m) => m.id === id);
    if (!mark?.note) return;
    if (!text && id.startsWith("local-")) {
      s.commitBoard({ ...present, marks: present.marks.filter((m) => m.id !== id) });
      return;
    }
    const updated: Mark = { ...mark, note: { ...mark.note, text } };
    s.commitBoard({ ...present, marks: present.marks.map((m) => (m.id === id ? updated : m)) });
    if (id.startsWith("local-")) s.publishNote(updated);
    setFocusMark(null);
  }, []);

  const onResolve = useCallback((id: string) => {
    const s = live.current.state;
    const present = s.present();
    s.commitBoard({ ...present, marks: present.marks.map((m) => (m.id === id ? { ...m, status: "resolved" } : m)) });
    if (!id.startsWith("local-")) void s.client.resolveMark(id);
  }, []);

  const onTextDone = (text: string): void => {
    const at = textDraft;
    setTextDraft(null);
    if (!at || !text) return;
    const z = cameraRef.current.z;
    finishDraw({ id: newId("ink"), seed: newSeed(), kind: "text", x: at.x, y: at.y + TEXT_PX / z, text, size: TEXT_PX / z });
  };

  const onDiveMark = useCallback((cardId: string, shapes: InkShape[], viewportMode: "desktop" | "mobile") => {
    void live.current.state.client.postMark({ cardId, shapes, surface: "deep-dive", viewport: viewportMode });
  }, []);

  const onZoomIn = useCallback(() => {
    setInstantUi(false);
    applyCamera(zoomStep(cameraRef.current, live.current.viewport, 1), true);
  }, [applyCamera]);

  const onZoomOut = useCallback(() => {
    setInstantUi(false);
    applyCamera(zoomStep(cameraRef.current, live.current.viewport, -1), true);
  }, [applyCamera]);

  const onZoomReset = useCallback(() => {
    setInstantUi(false);
    applyCamera(resetZoom(cameraRef.current, live.current.viewport), true);
  }, [applyCamera]);

  const onUndoBtn = useCallback(() => {
    setInstantUi(false);
    live.current.state.undo();
  }, []);

  const onRedoBtn = useCallback(() => {
    setInstantUi(false);
    live.current.state.redo();
  }, []);

  const onCloseDive = useCallback(() => setDiveId(null), []);

  // ── memoized derived render data ──────────────────────────────────────────
  const ranks = useMemo(() => stackRanks(board.cards), [board.cards]);
  const frames = useMemo(() => new Map(board.cards.map((c) => [c.id, c.frame])), [board.cards]);
  const selectedCards = useMemo(() => board.cards.filter((c) => selection.has(c.id)), [board.cards, selection]);
  const diveCard = useMemo(() => (diveId ? board.cards.find((c) => c.id === diveId) : undefined), [board.cards, diveId]);
  const inkBounds = useMemo(() => board.ink.filter((s) => inkSelection.has(s.id)).map(shapeBounds), [board.ink, inkSelection]);
  const closeDialog = useCallback(() => setDialog(null), []);

  const onDragOver = (e: ReactDragEvent<HTMLDivElement>): void => {
    if (e.dataTransfer.types.includes("Files")) e.preventDefault();
  };
  const onDrop = (e: ReactDragEvent<HTMLDivElement>): void => {
    const files = imageFiles(e.dataTransfer.files);
    if (files.length === 0) return;
    e.preventDefault();
    const at = screenToWorld(cameraRef.current, localPoint(e));
    files.forEach((f, i) => void insertImage(f, { x: at.x + i * 24, y: at.y + i * 24 }));
  };

  const effectiveTool: Tool = spaceHeld ? "hand" : tool;
  const farAway = camera.z < LOD_ZOOM;

  return (
    <div className="app">
      <div
        ref={rootRef}
        className="canvas"
        data-tool={effectiveTool}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <BayerBackground ref={bayerRef} initialCamera={camera} viewport={viewport} palette={state.palette} />
        <div ref={worldRef} className="world" style={{ transform: cameraTransform(camera) }}>
          <FrameLayer frames={board.frames} selected={selectedFrame} editing={editingFrame} z={camera.z} onRename={onRenameFrame} />
          <LineageLayer cards={board.cards} edges={board.edges} z={camera.z} />
          <div className="cards-layer" style={{ "--z": camera.z } as CSSProperties}>
            {board.cards.map((card) =>
              card.kind === "x-post" ? (
                <XPostCard key={card.id} card={card} rank={ranks.get(card.id) ?? 0} selected={selection.has(card.id)} />
              ) : card.kind === "image" ? (
                <ImageCard key={card.id} card={card} rank={ranks.get(card.id) ?? 0} selected={selection.has(card.id)} />
              ) : (
                <ArtifactCard
                  key={card.id}
                  card={card}
                  rank={ranks.get(card.id) ?? 0}
                  selected={selection.has(card.id)}
                  engaged={engaged === card.id}
                  farAway={farAway}
                  onExpand={setDiveId}
                />
              ),
            )}
          </div>
          <InkLayer ink={board.ink} marks={board.marks} cards={board.cards} />
          <ActiveInkOverlay ref={activeInkRef} />
          <div className="notes-layer">
            {board.marks.map((m) => {
              const frame = frames.get(m.cardId);
              return frame ? <MarkNote key={m.id} mark={m} frame={frame} autoFocus={focusMark === m.id} onText={onNoteText} onResolve={onResolve} /> : null;
            })}
            {textDraft && <TextDraftInput at={textDraft} z={camera.z} onDone={onTextDone} />}
          </div>
          <SelectionOverlay ref={selectionRef} selected={selectedCards} z={camera.z} showHandles={tool === "select"} inkBounds={inkBounds} />
        </div>
        <LaserOverlay ref={laserRef} />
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
          e.currentTarget.value = "";
          for (const f of files) void insertImage(f);
        }}
      />
      <CollapsibleDock tool={tool} onTool={setToolFromPointer} locked={toolLocked} onToggleLock={toggleLock} onAction={onAction} instant={instantUi} />
      {dialog && (
        <GenerateDialog key={dialog} mode={dialog} onClose={closeDialog} onPlace={placeDiagram} onSend={(p) => void sendTextToDiagram(p)} onEmbed={(u) => void embedUrl(u)} />
      )}
      {toast && (
        <div key={toast.id} className="toast" role="status">
          {toast.text}
        </div>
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
      <PaletteSwitcher palette={state.palette} onPalette={state.choosePalette} status={state.status} />
      {diveCard && <DeepDiveModal card={diveCard} palette={state.palette} client={client} onClose={onCloseDive} onMark={onDiveMark} />}
    </div>
  );
}
