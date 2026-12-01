import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { BayerBackground } from "./components/BayerBackground";
import { CollapsibleDock, PaletteSwitcher, TOOL_KEYS, ViewControls } from "./components/CollapsibleDock";
import { DeepDiveModal } from "./components/DeepDiveModal";
import { LineageLayer, SelectionOverlay } from "./components/WorldOverlays";
import { noteAnchor, noteOffset } from "./engine/bindings";
import { applyWheel, cameraTransform, fitBounds, IDENTITY, panBy, resetZoom, screenToWorld, unionBounds, zoomLabel, zoomStep, type Camera, type Viewport } from "./engine/camera";
import {
  bringToFront,
  cardAt,
  eraseAt,
  historyShortcut,
  marqueeSelect,
  moveCards,
  normalizeRect,
  resizeCard,
  shapeBounds,
  snapMove,
  SNAP_THRESHOLD_PX,
  stackRanks,
  type Corner,
  type Guide,
} from "./engine/interaction";
import { ArtifactCard, LOD_ZOOM } from "./primitives/ArtifactCard";
import { InkLayer } from "./primitives/InkLayer";
import { MarkNote } from "./primitives/MarkNote";
import { useXPasteIngest, XPostCard } from "./primitives/XPostCard";
import type { Board, Bounds, Card, InkShape, Mark, Point, RoughKind, Tool } from "./types";
import { useBoardState } from "./useBoardState";

type Gesture =
  | { kind: "pan"; last: Point }
  | { kind: "move"; ids: ReadonlySet<string>; origin: Point; moved: boolean; result: Board | null }
  | { kind: "resize"; id: string; corner: Corner; origin: Point; result: Board | null }
  | { kind: "marquee"; origin: Point; base: ReadonlySet<string> }
  | { kind: "draw"; shape: InkShape }
  | { kind: "erase"; result: Board };

type TextDraft = { readonly x: number; readonly y: number };

const PEN_PX = 5;
const TEXT_PX = 24;
const ERASE_PX = 8;
const DRAG_SLOP_PX = 3;
const DOUBLE_TAP_MS = 350;
const SHAPE_TOOLS: Partial<Record<Tool, RoughKind>> = { rect: "rect", oval: "ellipse", line: "line", arrow: "arrow" };

const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
const newSeed = (): number => Math.floor(Math.random() * 2 ** 31);

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  return !!el && (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");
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

function extendShape(shape: InkShape, p: Point, pressure: number): InkShape {
  if (shape.kind === "stroke") return { ...shape, points: [...shape.points, [p.x, p.y, pressure]] };
  if (shape.kind === "text") return shape;
  return { ...shape, x2: p.x, y2: p.y };
}

function TextDraftInput({ at, z, onDone }: { at: TextDraft; z: number; onDone: (text: string) => void }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      ref={ref}
      className="ink-text-draft"
      style={{ left: at.x, top: at.y, fontSize: TEXT_PX / z }}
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
  const [viewport, setViewport] = useState<Viewport>(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [camera, setCamera] = useState<Camera>(IDENTITY);
  const [tool, setTool] = useState<Tool>("select");
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [engaged, setEngaged] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<Bounds | null>(null);
  const [guides, setGuides] = useState<readonly Guide[]>([]);
  const [inkDraft, setInkDraft] = useState<InkShape | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [gestureKind, setGestureKind] = useState<Gesture["kind"] | null>(null);
  const [diveId, setDiveId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [focusMark, setFocusMark] = useState<string | null>(null);
  const gestureRef = useRef<Gesture | null>(null);

  const fitTo = useCallback((b: Board) => {
    const bounds = boardBounds(b);
    const rect = rootRef.current?.getBoundingClientRect();
    if (bounds && rect) setCamera(fitBounds(bounds, { w: rect.width, h: rect.height }));
  }, []);

  const state = useBoardState(fitTo);
  const { board, client } = state;
  const live = useRef({ camera, tool, spaceHeld, selection, engaged, state });
  live.current = { camera, tool, spaceHeld, selection, engaged, state };

  // ── viewport, wheel, keyboard ─────────────────────────────────────────────
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ro = new ResizeObserver(([entry]) => entry && setViewport({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(root);
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const r = root.getBoundingClientRect();
      const input = { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, x: e.clientX - r.left, y: e.clientY - r.top };
      setCamera((c) => applyWheel(c, input));
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      root.removeEventListener("wheel", onWheel);
    };
  }, []);

  const fit = useCallback(() => fitTo(live.current.state.present()), [fitTo]);

  useEffect(() => {
    if (diveId) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isEditableTarget(e.target)) return;
      const h = historyShortcut(e);
      if (h) {
        e.preventDefault();
        live.current.state[h]();
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        const vp = { w: window.innerWidth, h: window.innerHeight };
        const zoom = e.key === "=" || e.key === "+" ? 1 : e.key === "-" ? -1 : e.key === "0" ? 0 : null;
        if (zoom === null) return;
        e.preventDefault();
        setCamera((c) => (zoom === 0 ? resetZoom(c, vp) : zoomStep(c, vp, zoom)));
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
        setTool("select");
        return;
      }
      const next = e.altKey || e.shiftKey ? undefined : TOOL_KEYS.get(e.key.toLowerCase());
      if (next) setTool(next);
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
  }, [diveId, fit]);

  useXPasteIngest((url) => {
    const s = live.current.state;
    if (client.online) {
      void client.ingestX(url).then((ok) => {
        if (ok && s.status !== "live") void s.reload();
      });
      return;
    }
    const center = screenToWorld(live.current.camera, { x: viewport.w / 2, y: viewport.h / 2 });
    const card: Card = { id: newId("x-pending"), kind: "x-post", title: url, rev: 1, order: "", frame: { x: center.x - 200, y: center.y - 100, w: 400, h: 200 } };
    const present = s.present();
    s.commitBoard(bringToFront({ ...present, cards: [...present.cards, card] }, new Set([card.id])));
  });

  // ── pointer gestures ──────────────────────────────────────────────────────
  const localPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = rootRef.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };

  const begin = (g: Gesture | null): void => {
    gestureRef.current = g;
    setGestureKind(g?.kind ?? null);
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

  const startSelect = (e: ReactPointerEvent, world: Point): void => {
    const target = e.target instanceof Element ? e.target : null;
    const handle = target?.closest<SVGElement>("[data-handle]");
    if (handle?.dataset.cardId) {
      begin({ kind: "resize", id: handle.dataset.cardId, corner: handle.dataset.handle as Corner, origin: world, result: null });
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
      setSelection(ids);
      if (engaged !== id) setEngaged(null);
      begin({ kind: "move", ids, origin: world, moved: false, result: null });
      return;
    }
    setEngaged(null);
    const base = e.shiftKey ? selection : new Set<string>();
    setSelection(base);
    begin({ kind: "marquee", origin: world, base });
  };

  const startNote = (world: Point): void => {
    const present = state.present();
    const card = cardAt(present.cards, world) ?? nearestCard(present.cards, world);
    if (!card) return;
    const mark: Mark = { id: newId("local"), label: nextMarkLabel(present.marks), cardId: card.id, status: "open", note: { text: "", ...noteOffset(card.frame, world) } };
    state.commitBoard({ ...present, marks: [...present.marks, mark] });
    setFocusMark(mark.id);
    setTool("select");
  };

  const startDraw = (e: ReactPointerEvent, world: Point): void => {
    const base = { id: newId("ink"), seed: newSeed() };
    const rough = SHAPE_TOOLS[tool];
    const shape: InkShape = rough
      ? { ...base, kind: rough, x1: world.x, y1: world.y, x2: world.x, y2: world.y, fill: e.altKey && (rough === "rect" || rough === "ellipse") }
      : { ...base, kind: "stroke", size: PEN_PX / camera.z, points: [[world.x, world.y, e.pointerType === "pen" ? e.pressure : 0.5]] };
    setInkDraft(shape);
    begin({ kind: "draw", shape });
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button === 2 || diveId) return;
    const screen = localPoint(e);
    const world = screenToWorld(camera, screen);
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
      const result = eraseAt(state.present(), world, ERASE_PX / camera.z);
      state.setDraft(result);
      begin({ kind: "erase", result });
      return;
    }
    startDraw(e, world);
  };

  const dragMove = (g: Extract<Gesture, { kind: "move" }>, world: Point): void => {
    const dx = world.x - g.origin.x;
    const dy = world.y - g.origin.y;
    if (!g.moved && Math.hypot(dx, dy) * camera.z < DRAG_SLOP_PX) return;
    g.moved = true;
    const base = bringToFront(state.present(), g.ids);
    const moving = unionBounds(base.cards.filter((c) => g.ids.has(c.id)).map((c) => c.frame));
    if (!moving) return;
    const targets = base.cards.filter((c) => !g.ids.has(c.id)).map((c) => c.frame);
    const snap = snapMove({ ...moving, x: moving.x + dx, y: moving.y + dy }, targets, SNAP_THRESHOLD_PX / camera.z);
    g.result = moveCards(base, g.ids, dx + snap.dx, dy + snap.dy);
    state.setDraft(g.result);
    setGuides(snap.guides);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const g = gestureRef.current;
    if (!g) return;
    const screen = localPoint(e);
    const world = screenToWorld(camera, screen);
    switch (g.kind) {
      case "pan":
        setCamera((c) => panBy(c, screen.x - g.last.x, screen.y - g.last.y));
        g.last = screen;
        return;
      case "move":
        return dragMove(g, world);
      case "resize":
        g.result = resizeCard(bringToFront(state.present(), new Set([g.id])), g.id, g.corner, world.x - g.origin.x, world.y - g.origin.y);
        state.setDraft(g.result);
        return;
      case "marquee": {
        const rect = normalizeRect(g.origin, world);
        setMarquee(rect);
        setSelection(new Set([...g.base, ...marqueeSelect(board.cards, rect)]));
        return;
      }
      case "draw":
        g.shape = extendShape(g.shape, world, e.pointerType === "pen" ? e.pressure : 0.5);
        setInkDraft(g.shape);
        return;
      case "erase":
        g.result = eraseAt(g.result, world, ERASE_PX / camera.z);
        state.setDraft(g.result);
        return;
    }
  };

  const finishDraw = (shape: InkShape): void => {
    setInkDraft(null);
    if (!isShapeBigEnough(shape, camera.z)) return;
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
    if (g.kind === "move") state.commitBoard(g.result ?? bringToFront(state.present(), g.ids));
    if (g.kind === "resize" && g.result) state.commitBoard(g.result);
    if (g.kind === "erase") state.commitBoard(g.result);
    if (g.kind === "marquee") setMarquee(null);
    if (g.kind === "draw") finishDraw(g.shape);
    state.setDraft(null);
    setGuides([]);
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
    finishDraw({ id: newId("ink"), seed: newSeed(), kind: "text", x: at.x, y: at.y + TEXT_PX / camera.z, text, size: TEXT_PX / camera.z });
  };

  const onDiveMark = useCallback((cardId: string, shapes: InkShape[], viewport: "desktop" | "mobile") => {
    void live.current.state.client.postMark({ cardId, shapes, surface: "deep-dive", viewport });
  }, []);

  // ── render ────────────────────────────────────────────────────────────────
  const ranks = stackRanks(board.cards);
  const effectiveTool: Tool = spaceHeld ? "hand" : tool;
  const farAway = camera.z < LOD_ZOOM;
  const selectedCards = board.cards.filter((c) => selection.has(c.id));
  const frames = new Map(board.cards.map((c) => [c.id, c.frame]));
  const diveCard = board.cards.find((c) => c.id === diveId);
  const vp = viewport;

  return (
    <div className="app">
      <div
        ref={rootRef}
        className="canvas"
        data-tool={effectiveTool}
        data-gesture={gestureKind ?? undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <BayerBackground camera={camera} viewport={viewport} palette={state.palette} />
        <div className="world" style={{ transform: cameraTransform(camera), "--z": camera.z } as CSSProperties}>
          <LineageLayer cards={board.cards} edges={board.edges} z={camera.z} />
          <div className="cards-layer">
            {board.cards.map((card) =>
              card.kind === "x-post" ? (
                <XPostCard key={card.id} card={card} rank={ranks.get(card.id) ?? 0} selected={selection.has(card.id)} />
              ) : (
                <ArtifactCard
                  key={card.id}
                  card={card}
                  palette={state.palette}
                  rank={ranks.get(card.id) ?? 0}
                  selected={selection.has(card.id)}
                  engaged={engaged === card.id}
                  farAway={farAway}
                  onExpand={setDiveId}
                />
              ),
            )}
          </div>
          <InkLayer ink={board.ink} draft={inkDraft} marks={board.marks} cards={board.cards} />
          <div className="notes-layer">
            {board.marks.map((m) => {
              const frame = frames.get(m.cardId);
              return frame ? <MarkNote key={m.id} mark={m} frame={frame} autoFocus={focusMark === m.id} onText={onNoteText} onResolve={onResolve} /> : null;
            })}
            {textDraft && <TextDraftInput at={textDraft} z={camera.z} onDone={onTextDone} />}
          </div>
          <SelectionOverlay selected={selectedCards} marquee={marquee} guides={guides} z={camera.z} showHandles={tool === "select" && gestureKind !== "move"} />
        </div>
      </div>

      <CollapsibleDock tool={tool} onTool={setTool} />
      <ViewControls
        zoom={zoomLabel(camera)}
        onZoomIn={() => setCamera((c) => zoomStep(c, vp, 1))}
        onZoomOut={() => setCamera((c) => zoomStep(c, vp, -1))}
        onZoomReset={() => setCamera((c) => resetZoom(c, vp))}
        onFit={fit}
        onUndo={state.undo}
        onRedo={state.redo}
        canUndo={state.canUndo}
        canRedo={state.canRedo}
      />
      <PaletteSwitcher palette={state.palette} onPalette={state.choosePalette} status={state.status} />
      {diveCard && <DeepDiveModal card={diveCard} palette={state.palette} client={client} onClose={() => setDiveId(null)} onMark={onDiveMark} />}
    </div>
  );
}
