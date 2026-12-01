import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { BayerBackground, type BayerBackgroundHandle } from "./components/BayerBackground";
import { CollapsibleDock, PaletteSwitcher, TOOL_KEYS, ViewControls } from "./components/CollapsibleDock";
import { DeepDiveModal } from "./components/DeepDiveModal";
import { LineageLayer, SelectionOverlay, type SelectionOverlayHandle } from "./components/WorldOverlays";
import { arrowHead, lineagePath, noteAnchor, noteLeader, noteOffset } from "./engine/bindings";
import { applyWheel, cameraTransform, fitBounds, IDENTITY, panBy, resetZoom, screenToWorld, unionBounds, zoomLabel, zoomStep, type Camera, type Viewport } from "./engine/camera";
import {
  bringToFront,
  cardAt,
  createSnapIndex,
  eraseAt,
  historyShortcut,
  marqueeSelect,
  moveCards,
  normalizeRect,
  resizeCard,
  shapeBounds,
  snapMoveIndexed,
  SNAP_THRESHOLD_PX,
  stackRanks,
  type Corner,
  type Guide,
  type SnapIndex,
} from "./engine/interaction";
import { ArtifactCard, LOD_ZOOM } from "./primitives/ArtifactCard";
import { ActiveInkOverlay, InkLayer, type ActiveInkOverlayHandle } from "./primitives/InkLayer";
import { MarkNote } from "./primitives/MarkNote";
import { useXPasteIngest, XPostCard } from "./primitives/XPostCard";
import type { Board, Bounds, Card, Edge, Frame, InkPoint, InkShape, Mark, Point, RoughKind, Tool } from "./types";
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
    }
  | { kind: "erase"; result: Board };

type TextDraft = { readonly x: number; readonly y: number };

const PEN_PX = 5;
const TEXT_PX = 24;
const ERASE_PX = 8;
const DRAG_SLOP_PX = 3;
const DOUBLE_TAP_MS = 350;
const CAMERA_SETTLE_MS = 120;
const SHAPE_TOOLS: Partial<Record<Tool, RoughKind>> = { rect: "rect", oval: "ellipse", line: "line", arrow: "arrow" };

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
  const live = useRef({ tool, spaceHeld, selection, engaged, state, viewport });
  live.current = { tool, spaceHeld, selection, engaged, state, viewport };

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
        setToolFromKeyboard("select");
        return;
      }
      const next = e.altKey || e.shiftKey ? undefined : TOOL_KEYS.get(e.key.toLowerCase());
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
  }, [applyCamera, diveId, fit, setToolFromKeyboard]);

  useXPasteIngest((url) => {
    const s = live.current.state;
    if (client.online) {
      void client.ingestX(url).then((ok) => {
        if (ok && s.status !== "live") void s.reload();
      });
      return;
    }
    const vp = live.current.viewport;
    const center = screenToWorld(cameraRef.current, { x: vp.w / 2, y: vp.h / 2 });
    const card: Card = { id: newId("x-pending"), kind: "x-post", title: url, rev: 1, order: "", frame: { x: center.x - 200, y: center.y - 100, w: 400, h: 200 } };
    const present = s.present();
    s.commitBoard(bringToFront({ ...present, cards: [...present.cards, card] }, new Set([card.id])));
  });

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
    lastTapRef.current = { id, t: now };
    return last !== null && last.id === id && now - last.t < DOUBLE_TAP_MS;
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

  const flushDragDom = (g: Extract<Gesture, { kind: "move" }>): void => {
    const session = g.session;
    if (!session) return;
    const dx = g.lastDx;
    const dy = g.lastDy;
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
    selectionRef.current?.setGuides(g.lastGuides);
  };

  const startSelect = (e: ReactPointerEvent, world: Point): void => {
    const target = e.target instanceof Element ? e.target : null;
    const handle = target?.closest<SVGElement>("[data-handle]");
    if (handle?.dataset.cardId) {
      const id = handle.dataset.cardId;
      begin({ kind: "resize", id, corner: handle.dataset.handle as Corner, origin: world, base: bringToFront(state.present(), new Set([id])), result: null });
      return;
    }
    const id = target?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
    if (id && isDoubleTap(id)) {
      // Double-click engages a live artifact so its iframe receives pointer events until Esc / click away.
      if (board.cards.find((c) => c.id === id)?.kind !== "x-post") setEngaged(id);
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
    setToolFromPointer("select");
  };

  const startDraw = (e: ReactPointerEvent, world: Point): void => {
    const rough = SHAPE_TOOLS[tool];
    const g: Extract<Gesture, { kind: "draw" }> = {
      kind: "draw",
      id: newId("ink"),
      seed: newSeed(),
      drawKind: rough ?? "stroke",
      size: PEN_PX / cameraRef.current.z,
      points: rough ? [] : [[world.x, world.y, e.pointerType === "pen" ? e.pressure : 0.5]],
      x1: world.x,
      y1: world.y,
      x2: world.x,
      y2: world.y,
      fill: Boolean(rough && e.altKey && (rough === "rect" || rough === "ellipse")),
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
    flushDragDom(g);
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
    const world = screenToWorld(cameraRef.current, screen);
    switch (g.kind) {
      case "move":
        return dragMove(g, world);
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
  };

  const onPointerUp = (): void => {
    const g = gestureRef.current;
    if (!g) return;
    begin(null);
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
    if (g.kind === "draw") {
      const finalized: InkShape =
        g.drawKind === "stroke"
          ? { id: g.id, seed: g.seed, kind: "stroke", size: g.size, points: g.points.slice() }
          : { id: g.id, seed: g.seed, kind: g.drawKind, x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, fill: g.fill };
      finishDraw(finalized);
    }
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
      >
        <BayerBackground ref={bayerRef} initialCamera={camera} viewport={viewport} palette={state.palette} />
        <div ref={worldRef} className="world" style={{ transform: cameraTransform(camera) }}>
          <LineageLayer cards={board.cards} edges={board.edges} z={camera.z} />
          <div className="cards-layer" style={{ "--z": camera.z } as CSSProperties}>
            {board.cards.map((card) =>
              card.kind === "x-post" ? (
                <XPostCard key={card.id} card={card} rank={ranks.get(card.id) ?? 0} selected={selection.has(card.id)} />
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
          <SelectionOverlay ref={selectionRef} selected={selectedCards} z={camera.z} showHandles={tool === "select"} />
        </div>
      </div>

      <CollapsibleDock tool={tool} onTool={setToolFromPointer} instant={instantUi} />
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
