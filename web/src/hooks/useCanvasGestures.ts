import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { LaserOverlayHandle } from "../components/LaserOverlay";
import { prefersReducedMotion } from "../components/motion";
import type { RiggingBoxHandle } from "../components/RiggingBox";
import type { SelectionOverlayHandle } from "../components/WorldOverlays";
import type { ArrowPrefs } from "../engine/arrowPrefs";
import { MIN_FLING_PX_PER_S } from "../engine/cameraMotion";
import { panBy, pinchCamera, screenToWorld } from "../engine/camera";
import { createFrameBatch } from "../engine/frameBatch";
import { moveToFrame } from "../engine/frameShortcut";
import { cancelGesture, createDomJournal, penRest, type PenRest } from "../engine/gesture";
import { bucketFill } from "../engine/bucketFill";
import { eraseAt } from "../engine/eraseInk";
import { normalizeRect } from "../engine/planeGeometry";
import type { NoteResizeEdge } from "../engine/notePlacement";
import type { TargetLookup } from "../engine/noteTargetBounds";
import type { RigHandle } from "../engine/rigHandles";
import { resolveBoardInk } from "../engine/anchoredInk";
import {
  findSnapIndexed,
  SNAP_RADIUS_PX,
  type SnapHit,
  type SnapTargetIndex,
} from "../engine/snap";
import { trackVelocity } from "../engine/spring";
import { contentHeights, heightKey } from "../primitives/ArtifactCard";
import type { ActiveInkOverlayHandle } from "../primitives/InkLayer";
import { autoGrow } from "../primitives/MarkNote";
import type { Board, Card, Frame, InkShape, Tool } from "../types";
import type { Point } from "../../../src/domain/geo";
import type { useBoardState } from "../useBoardState";
import { ANIMATION_FRAMES } from "./animationFrames";
import { snapHitsKey } from "./canvasHelpers";
import { patchEdge } from "./edgePatch";
import { isEditableTarget } from "./editableTarget";
import { NO_HITS, NO_NOTES } from "./emptyCollections";
import { applyMarqueeFrame, commitLassoGesture, commitMarqueeGesture } from "./gestureAreaSelect";
import { applyDrawFrame, commitDrawGesture, isShapeBigEnough, startDrawGesture } from "./gestureDraw";
import { applyEdgeBend } from "./gestureEdgeBend";
import { applyEraseFrame, commitEraseGesture } from "./gestureErase";
import { applyFrameMove, commitFrameDrawGesture, commitFrameMoveGesture } from "./gestureFrames";
import { applyMoveFrame, commitMoveGesture } from "./gestureMove";
import { applyRigFrame, commitRigGesture } from "./gestureRig";
import { startSelectGesture } from "./gestureStart";
import {
  INSTANT_GESTURES,
  PINCH_PREEMPTS,
  type Gesture,
  type GestureContext,
  type PendingMove,
} from "./gestureTypes";
import type { MoveSession } from "./moveSession";
import { newId } from "./newIds";
import { DOUBLE_TAP_MS, ERASE_PX, FLING_STALE_MS, HOVER_INTENT_MS } from "./pointerThresholds";
import { buildRigDomBindings } from "./rigDomBindings";
import { tryDoubleTapRigHandle } from "./rigDoubleTap";
import type { TextDraft } from "./textDraft";
import { commitTextDraft } from "./textDraftCommit";
import { visibleInk } from "./visibleInk";
import {
  applyNoteMoveFrame,
  applyNoteResizeFrame,
  buildNoteMoveGesture,
  buildNoteResizeGesture,
  commitNoteMoveGesture,
  commitNoteResize,
} from "./gestureNotes";
import type { CameraController } from "./useCameraController";
import type { SectionAnchorsController } from "./useSectionAnchors";
import type { SelectionController } from "./useSelectionState";

type BoardStateHandle = ReturnType<typeof useBoardState>;
type GestureOf = { readonly [K in Gesture["kind"]]: Extract<Gesture, { kind: K }> };
type GestureFrames = {
  readonly [K in Gesture["kind"]]: (gesture: GestureOf[K], move: PendingMove) => void;
};
type GestureFinishers = {
  readonly [K in Gesture["kind"]]: (
    gesture: GestureOf[K],
    event: ReactPointerEvent<HTMLDivElement>,
    notify: (text: string) => void,
  ) => void;
};

export interface CanvasRefs {
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly worldRef: React.RefObject<HTMLDivElement | null>;
  readonly activeInkRef: React.RefObject<ActiveInkOverlayHandle | null>;
  readonly selectionOverlayRef: React.RefObject<SelectionOverlayHandle | null>;
  readonly laserRef: React.RefObject<LaserOverlayHandle | null>;
  readonly rigRef: React.RefObject<RiggingBoxHandle | null>;
}

export interface UseCanvasGesturesOptions {
  readonly state: BoardStateHandle;
  readonly board: Board;
  readonly tool: Tool;
  readonly spaceHeld: boolean;
  readonly diveId: string | null;
  readonly searchOpen: boolean;
  readonly frames: ReadonlyMap<string, Frame>;
  readonly targets: TargetLookup;
  readonly selectedCards: readonly Card[];
  readonly selectedShapes: readonly InkShape[];
  readonly hoverTargetIndex: SnapTargetIndex | null;
  readonly refs: CanvasRefs;
  readonly gestureRef: React.MutableRefObject<Gesture | null>;
  readonly arrowPrefsRef: React.RefObject<ArrowPrefs>;
  readonly cameraController: CameraController;
  readonly selectionState: SelectionController;
  readonly sectionAnchors: SectionAnchorsController;
  readonly onGestureInteractingChange: (active: boolean) => void;
  readonly setHoverCardId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setTextDraft: React.Dispatch<React.SetStateAction<TextDraft | null>>;
  readonly textDraft: TextDraft | null;
  readonly afterCreate: () => boolean;
  readonly startNote: (world: Point) => void;
  readonly connectCards: (from: string, to: string) => void;
}

export interface CanvasGesturesController {
  readonly rigActive: RigHandle | null;
  readonly snapHits: readonly SnapHit[];
  readonly abortGestureRef: React.RefObject<() => boolean>;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly shortcutRef: React.RefObject<HTMLLabelElement | null>;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>, notify: (text: string) => void) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  readonly onRigHandle: (handle: RigHandle, event: ReactPointerEvent<SVGGElement>) => void;
  readonly onNoteHead: (id: string, event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onNoteResize: (
    id: string,
    edge: NoteResizeEdge,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => void;
  readonly onTextDone: (raw: string | null) => void;
}

function draggedCards(gesture: Gesture | null): ReadonlySet<string> {
  if (gesture?.kind === "move") return gesture.ids;
  if (gesture?.kind === "rig") return gesture.cardIds;
  return new Set();
}

const keepFreehandInk = (): void => {};

export function useCanvasGestures(options: UseCanvasGesturesOptions): CanvasGesturesController {
  const {
    state,
    board,
    tool,
    spaceHeld,
    diveId,
    searchOpen,
    frames,
    targets,
    selectedCards,
    selectedShapes,
    hoverTargetIndex,
    refs,
    gestureRef,
    arrowPrefsRef,
    cameraController,
    selectionState,
    sectionAnchors,
    onGestureInteractingChange,
    setHoverCardId,
    setTextDraft,
    textDraft,
    afterCreate,
    startNote,
    connectCards,
  } = options;

  const { rootRef, worldRef, activeInkRef, selectionOverlayRef, laserRef, rigRef } = refs;
  const { cameraRef, applyCamera, stopCameraMotion, runCameraMotion, localPoint } = cameraController;
  const {
    selection,
    setSelection,
    inkSelection,
    setInkSelection,
    selectedNotes,
    setSelectedNotes,
    selectedEdge,
    setSelectedEdge,
    restoreSelectionSnapshot,
    commitEdge,
  } = selectionState;
  const { anchorLayoutsRef, resolveAndPatchAnchor } = sectionAnchors;

  const [journal] = useState(createDomJournal);
  const shortcutRef = useRef<HTMLLabelElement>(null);

  // why: pointer capture hides the element under the pointer, so a drag tests this box instead of `event.target`.
  const shortcutBox = useRef<DOMRect | null>(null);
  const overShortcut = (event: ReactPointerEvent): boolean => {
    const box = shortcutBox.current;
    return (
      !!box &&
      event.clientX >= box.left && event.clientX < box.right &&
      event.clientY >= box.top && event.clientY < box.bottom
    );
  };

  const restRef = useRef<PenRest | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHold = useCallback(() => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    restRef.current = null;
  }, []);
  useEffect(() => cancelHold, [cancelHold]);

  const capturedPointerRef = useRef<number | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverPendingRef = useRef<string | null>(null);
  const [rigActive, setRigActive] = useState<RigHandle | null>(null);
  const [snapHits, setSnapHits] = useState<readonly SnapHit[]>(NO_HITS);
  const snapKeyRef = useRef("");

  useEffect(
    () => () => {
      if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    },
    [],
  );

  const showSnap = useCallback((hits: readonly SnapHit[]) => {
    const key = snapHitsKey(hits);
    if (key === snapKeyRef.current) return;
    snapKeyRef.current = key;
    setSnapHits(hits.length === 0 ? NO_HITS : hits);
  }, []);

  const panFrame = useMemo(
    () => createFrameBatch(ANIMATION_FRAMES, () => applyCamera(cameraRef.current, false)),
    [applyCamera, cameraRef],
  );
  useEffect(() => panFrame.cancel, [panFrame]);

  const pendingMoveRef = useRef<PendingMove | null>(null);
  const flushMoveRef = useRef<() => void>(() => {});
  const [gestureFrame] = useState(() =>
    createFrameBatch(ANIMATION_FRAMES, () => flushMoveRef.current()),
  );
  useEffect(() => gestureFrame.cancel, [gestureFrame]);

  const touchesRef = useRef(new Map<number, Point>());
  const lastTapRef = useRef<{ id: string; t: number } | null>(null);

  const isDoubleTap = (id: string): boolean => {
    const now = performance.now();
    const last = lastTapRef.current;
    const hit = last !== null && last.id === id && now - last.t < DOUBLE_TAP_MS;
    lastTapRef.current = hit ? null : { id, t: now };
    return hit;
  };

  const drawnInk = (sourceBoard: Board): InkShape[] => {
    const resolved = resolveBoardInk(
      sourceBoard.ink,
      sourceBoard.cards,
      anchorLayoutsRef.current,
      sourceBoard.frames,
    );
    return visibleInk({ ...sourceBoard, ink: resolved.ink }).filter(
      (shape) => !resolved.hiddenIds.has(shape.id),
    );
  };

  const capturePointer = (pointerId: number): void => {
    rootRef.current?.setPointerCapture(pointerId);
    capturedPointerRef.current = pointerId;
  };

  const beginGesture = (gesture: Gesture | null): void => {
    cancelHold();
    if (gesture?.kind === "move") {
      shortcutBox.current = shortcutRef.current?.getBoundingClientRect() ?? null;
    }
    gestureRef.current = gesture;
    onGestureInteractingChange(gesture !== null && INSTANT_GESTURES.has(gesture.kind));
    const root = rootRef.current;
    if (root) {
      delete root.dataset.dragging;
      if (gesture) root.dataset.gesture = gesture.kind;
      else delete root.dataset.gesture;
    }
    state.draggingRef.current = draggedCards(gesture);
  };

  const markDragging = (): void => {
    if (rootRef.current) rootRef.current.dataset.dragging = "";
    onGestureInteractingChange(true);
  };

  const endMoveDom = (session: MoveSession | null): void => {
    journal.rewind();
    activeInkRef.current?.setPreviewShapes(null);
    if (session?.carryRig) rigRef.current?.setDragOffset(0, 0, false);
  };

  const gestureContext = (): GestureContext => ({
    state,
    board,
    tool,
    camera: cameraRef.current,
    worldEl: worldRef.current,
    journal,
    frames,
    targets,
    selectedCards,
    selectedShapes,
    anchorLayouts: anchorLayoutsRef.current,
    selection: selectionState,
    sectionAnchors,
    activeInk: activeInkRef.current,
    selectionOverlay: selectionOverlayRef.current,
    rig: rigRef.current,
    arrowPrefs: arrowPrefsRef.current,
    isDoubleTap,
    beginGesture,
    showSnap,
    markDragging,
    setTextDraft,
    afterCreate,
    connectCards,
    resolveAndPatchAnchor,
  });

  const rigHandleDown = (handle: RigHandle, event: ReactPointerEvent<SVGGElement>): void => {
    if (event.button !== 0 || tool !== "select" || spaceHeld) return;
    event.stopPropagation();
    event.preventDefault();
    capturePointer(event.pointerId);
    const present = state.present();
    if (
      !event.altKey && tryDoubleTapRigHandle(state.client.board, handle, present, selection, inkSelection, isDoubleTap, state.commitBoard)
    ) {
      return;
    }
    const world = screenToWorld(cameraRef.current, localPoint(event));
    const dom = buildRigDomBindings(worldRef.current, present, selection, inkSelection);
    beginGesture({
      kind: "rig",
      handle,
      insertPoint: event.altKey,
      origin: world,
      base: present,
      cardIds: selection,
      inkIds: inkSelection,
      result: null,
      dom,
    });
    setRigActive(handle);
  };
  const rigHandleRef = useRef(rigHandleDown);
  rigHandleRef.current = rigHandleDown;
  const onRigHandle = useCallback(
    (handle: RigHandle, event: ReactPointerEvent<SVGGElement>) =>
      rigHandleRef.current(handle, event),
    [],
  );

  const startPinch = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
    const current = gestureRef.current;
    const touches = [...touchesRef.current];
    const [first, second] = touches;
    const canPreempt =
      !current || PINCH_PREEMPTS.has(current.kind) || (current.kind === "move" && !current.moved);
    if (touches.length !== 2 || !first || !second || !canPreempt) return false;
    capturePointer(event.pointerId);
    event.preventDefault();
    panFrame.cancel();
    activeInkRef.current?.setDraft(null);
    selectionOverlayRef.current?.setMarquee(null);
    selectionOverlayRef.current?.setLasso(null);
    showSnap(NO_HITS);
    beginGesture({
      kind: "pinch",
      start: cameraRef.current,
      ids: [first[0], second[0]],
      from: [first[1], second[1]],
    });
    return true;
  };

  const pansOnPress = (event: ReactPointerEvent<HTMLDivElement>): boolean =>
    event.button === 1 || event.button === 2 || spaceHeld || tool === "hand";

  const startPan = (event: ReactPointerEvent<HTMLDivElement>, screen: Point): void => {
    event.preventDefault();
    beginGesture({
      kind: "pan",
      last: screen,
      xs: [{ t: event.timeStamp, x: screen.x }],
      ys: [{ t: event.timeStamp, x: screen.y }],
      velocity: { x: 0, y: 0 },
      at: event.timeStamp,
    });
  };

  const startTextDraft = (event: ReactPointerEvent<HTMLDivElement>, world: Point): void => {
    event.preventDefault();
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    setTextDraft({ key: newId("text"), x: world.x, y: world.y });
  };

  const startErase = (world: Point): void => {
    const present = state.present();
    const visual = drawnInk(present);
    const result = eraseAt(present, world, ERASE_PX / cameraRef.current.z, { visual });
    state.setDraft(result);
    beginGesture({ kind: "erase", base: present, result, last: world, trail: [], visual });
  };

  const startLasso = (world: Point): void => {
    if (selectedEdge !== null) setSelectedEdge(null);
    if (selection.size > 0) setSelection(new Set());
    if (inkSelection.size > 0) setInkSelection(new Set());
    beginGesture({ kind: "lasso", points: [world] });
  };

  const startToolGesture = (event: ReactPointerEvent<HTMLDivElement>, world: Point, screen: Point): void => {
    switch (tool) {
      case "select":
        return startSelectGesture(gestureContext(), event, world);
      case "note":
        event.preventDefault();
        startNote(world);
        return;
      case "text":
        return startTextDraft(event, world);
      case "erase":
        return startErase(world);
      case "bucket": {
        const present = state.present();
        state.commitBoard(bucketFill(present, world, drawnInk(present)));
        return;
      }
      case "laser":
        laserRef.current?.push(screen.x, screen.y);
        beginGesture({ kind: "laser" });
        return;
      case "lasso":
        return startLasso(world);
      case "frame":
        beginGesture({ kind: "frame-draw", origin: world });
        return;
      default:
        startDrawGesture(gestureContext(), event, world);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (diveId) return;
    stopCameraMotion();
    const screen = localPoint(event);
    if (event.pointerType === "touch") {
      touchesRef.current.set(event.pointerId, screen);
      if (touchesRef.current.size > 1) {
        startPinch(event);
        return;
      }
    }
    if (selectedNotes.size > 0 && !event.shiftKey) setSelectedNotes(NO_NOTES);
    const world = screenToWorld(cameraRef.current, screen);
    const isPanning = pansOnPress(event);
    if (isPanning || tool !== "text") capturePointer(event.pointerId);
    if (isPanning) startPan(event, screen);
    else startToolGesture(event, world, screen);
  };

  const showIdleSnap = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const world = screenToWorld(cameraRef.current, localPoint(event));
    const hit = hoverTargetIndex
      ? findSnapIndexed(world, hoverTargetIndex, SNAP_RADIUS_PX / cameraRef.current.z)
      : null;
    showSnap(hit ? [hit] : NO_HITS);
  };

  const trackHoverCard = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const hitCardId =
      event.target instanceof Element
        ? (event.target.closest<HTMLElement>(".card[data-card-id]")?.dataset.cardId ?? null)
        : null;
    if (hitCardId === hoverPendingRef.current) return;
    hoverPendingRef.current = hitCardId;
    if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    if (hitCardId === null) {
      hoverTimerRef.current = null;
      setHoverCardId(null);
    } else {
      hoverTimerRef.current = setTimeout(() => {
        hoverTimerRef.current = null;
        setHoverCardId(hitCardId);
      }, HOVER_INTENT_MS);
    }
  };

  const updateIdleHover = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if ((tool === "arrow" || tool === "line") && !spaceHeld) showIdleSnap(event);
    if ((tool === "select" || tool === "hand") && !diveId && !searchOpen) trackHoverCard(event);
  };

  const trackHold = (gesture: GestureOf["draw"], screen: Point): void => {
    const rest = penRest(restRef.current, screen, gesture.points.length);
    if (rest === restRef.current) return;
    cancelHold();
    gesture.snapped = undefined;
    if (!rest) return;
    restRef.current = rest;
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      void import("../engine/shapeRecognizer").then(({ recognizeShape }) => {
        if (restRef.current !== rest) return;
        const recognized = recognizeShape(gesture.points.slice(0, rest.samples));
        if (!recognized) return;
        const shape = { id: gesture.id, seed: gesture.seed, ...recognized };
        if (!isShapeBigEnough(shape, cameraRef.current.z)) return;
        gesture.snapped = shape;
        activeInkRef.current?.setDraft(shape);
      }, keepFreehandInk);
    }, 500);
  };

  const trackShortcutHover = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!shortcutRef.current) return;
    const over = overShortcut(event);
    if (over !== (shortcutRef.current.dataset.over === "true")) {
      journal.attr(shortcutRef.current, "data-over", String(over));
    }
  };

  const movePinch = (gesture: GestureOf["pinch"]): void => {
    const [idA, idB] = gesture.ids;
    const pointA = touchesRef.current.get(idA);
    const pointB = touchesRef.current.get(idB);
    if (!pointA || !pointB) return;
    cameraRef.current = pinchCamera(gesture.start, gesture.from, [pointA, pointB]);
    panFrame.schedule();
  };

  const movePan = (gesture: GestureOf["pan"], event: ReactPointerEvent<HTMLDivElement>, screen: Point): void => {
    cameraRef.current = panBy(
      cameraRef.current,
      screen.x - gesture.last.x,
      screen.y - gesture.last.y,
    );
    panFrame.schedule();
    gesture.last = screen;
    const vx = trackVelocity(gesture.xs, { t: event.timeStamp, x: screen.x });
    const vy = trackVelocity(gesture.ys, { t: event.timeStamp, x: screen.y });
    gesture.xs = vx.samples;
    gesture.ys = vy.samples;
    gesture.velocity = { x: vx.velocity, y: vy.velocity };
    gesture.at = event.timeStamp;
  };

  const recordPoint = (gesture: Gesture, event: ReactPointerEvent<HTMLDivElement>, world: Point, screen: Point): void => {
    if (gesture.kind === "draw" && gesture.drawKind === "stroke") {
      gesture.points.push([world.x, world.y, event.pointerType === "pen" ? event.pressure : 0.5]);
      if (!gesture.highlighter && !gesture.recognize) trackHold(gesture, screen);
    } else if (gesture.kind === "lasso") {
      gesture.points.push(world);
    } else if (gesture.kind === "erase") {
      gesture.trail.push(world);
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const gesture = gestureRef.current;
    if (!gesture) return updateIdleHover(event);
    if (gesture.kind === "move") trackShortcutHover(event);
    const screen = localPoint(event);
    if (event.pointerType === "touch" && touchesRef.current.has(event.pointerId)) {
      touchesRef.current.set(event.pointerId, screen);
    }
    if (gesture.kind === "pinch") return movePinch(gesture);
    if (gesture.kind === "pan") return movePan(gesture, event, screen);
    if (gesture.kind === "laser") {
      laserRef.current?.push(screen.x, screen.y);
      return;
    }
    const world = screenToWorld(cameraRef.current, screen);
    recordPoint(gesture, event, world, screen);
    pendingMoveRef.current = { world, altKey: event.altKey, shiftKey: event.shiftKey };
    gestureFrame.schedule();
  };

  const gestureFrames: GestureFrames = {
    pan: () => {},
    pinch: () => {},
    laser: () => {},
    "note-move": (gesture, { world, altKey }) =>
      applyNoteMoveFrame(
        gesture,
        world,
        altKey,
        cameraRef.current,
        journal,
        selectionOverlayRef.current,
        markDragging,
      ),
    "note-resize": (gesture, { world }) => applyNoteResizeFrame(gesture, world, journal),
    "edge-bend": (gesture, { world }) => applyEdgeBend(gestureContext(), gesture, world),
    move: (gesture, { world, altKey }) => applyMoveFrame(gestureContext(), gesture, world, altKey),
    "frame-move": (gesture, { world }) => applyFrameMove(gestureContext(), gesture, world),
    "frame-draw": (gesture, { world }) =>
      selectionOverlayRef.current?.setFramePreview(normalizeRect(gesture.origin, world)),
    lasso: (gesture) => selectionOverlayRef.current?.setLasso(gesture.points),
    rig: (gesture, move) => applyRigFrame(gestureContext(), gesture, move.world, move),
    marquee: (gesture, { world }) => applyMarqueeFrame(gestureContext(), gesture, world),
    draw: (gesture, { world }) => applyDrawFrame(gestureContext(), gesture, world),
    erase: (gesture) => applyEraseFrame(gestureContext(), gesture),
  };
  const applyGestureFrame = <K extends Gesture["kind"]>(
    kind: K,
    gesture: GestureOf[K],
    move: PendingMove,
  ): void => gestureFrames[kind](gesture, move);

  const flushGestureMove = (): void => {
    const gesture = gestureRef.current;
    const move = pendingMoveRef.current;
    pendingMoveRef.current = null;
    if (gesture && move) applyGestureFrame(gesture.kind, gesture, move);
  };
  flushMoveRef.current = flushGestureMove;

  const abortGesture = (): boolean => {
    const gesture = gestureRef.current;
    if (!gesture) return false;
    pendingMoveRef.current = null;
    gestureFrame.cancel();
    beginGesture(null);
    cancelGesture(gesture.kind, {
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
        const overlay = selectionOverlayRef.current;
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
        if (gesture.kind === "marquee") restoreSelectionSnapshot(gesture.prev);
      },
    });
    if (gesture.kind === "note-resize") {
      const textarea = gesture.el?.querySelector("textarea");
      if (textarea) autoGrow(textarea);
    }
    const pointerId = capturedPointerRef.current;
    capturedPointerRef.current = null;
    if (pointerId !== null && rootRef.current?.hasPointerCapture(pointerId)) {
      rootRef.current.releasePointerCapture(pointerId);
    }
    return true;
  };
  const abortGestureRef = useRef(abortGesture);
  abortGestureRef.current = abortGesture;

  const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
    touchesRef.current.delete(event.pointerId);
    const gesture = gestureRef.current;
    if (!gesture || (gesture.kind === "pinch" && !gesture.ids.includes(event.pointerId))) return;
    abortGesture();
  };

  const finishPan = (gesture: GestureOf["pan"], event: ReactPointerEvent<HTMLDivElement>): void => {
    panFrame.cancel();
    const shouldCoast =
      event.timeStamp - gesture.at <= FLING_STALE_MS &&
      Math.hypot(gesture.velocity.x, gesture.velocity.y) >= MIN_FLING_PX_PER_S &&
      !prefersReducedMotion();
    if (shouldCoast) {
      applyCamera(cameraRef.current, "hold");
      runCameraMotion({ kind: "inertia", velocity: gesture.velocity });
    } else {
      applyCamera(cameraRef.current, true);
    }
  };

  const finishMove = (
    gesture: GestureOf["move"],
    event: ReactPointerEvent<HTMLDivElement>,
    notify: (text: string) => void,
  ): void => {
    endMoveDom(gesture.session);
    selectionOverlayRef.current?.setGuides([]);
    showSnap(NO_HITS);
    if (gesture.moved && gesture.session && overShortcut(event)) {
      const id = shortcutRef.current?.dataset.frameShortcut;
      if (!id || state.readonly) return notify("Frame shortcut unavailable");
      const current = state.present();
      const result = moveToFrame(current, id, gesture.ids, gesture.inkIds, anchorLayoutsRef.current);
      if (result.board !== current) {
        state.commitBoard(result.board);
        selectionState.clearAllSelections({ includeEngaged: true });
      }
      notify(result.message);
      return;
    }
    commitMoveGesture(gestureContext(), gesture);
  };

  const finishRig = (gesture: GestureOf["rig"]): void => {
    journal.rewind();
    activeInkRef.current?.setPreviewShapes(null);
    rigRef.current?.setLive(null);
    showSnap(NO_HITS);
    setRigActive(null);
    commitRigGesture(gestureContext(), gesture);
    for (const id of gesture.cardIds) {
      const measured = contentHeights.get(heightKey(state.client.board, id));
      if (measured !== undefined) state.applyAutoFitHeight(id, measured);
    }
  };

  const gestureFinishers: GestureFinishers = {
    pinch: () => {
      panFrame.cancel();
      applyCamera(cameraRef.current, true);
    },
    "frame-move": (gesture) => {
      endMoveDom(gesture.session);
      commitFrameMoveGesture(gestureContext(), gesture);
    },
    "frame-draw": (gesture, event) =>
      commitFrameDrawGesture(
        gestureContext(),
        gesture,
        screenToWorld(cameraRef.current, localPoint(event)),
      ),
    lasso: (gesture) => commitLassoGesture(gestureContext(), gesture),
    laser: () => {},
    "note-move": (gesture) => {
      journal.rewind();
      commitNoteMoveGesture(gestureContext(), gesture);
    },
    "note-resize": (gesture) => {
      journal.rewind();
      const next = commitNoteResize(state.present(), gesture);
      if (next) state.commitBoard(next);
    },
    "edge-bend": (gesture) => {
      journal.rewind();
      const next = gesture.patch && patchEdge(state.present(), gesture.id, gesture.patch);
      if (next) commitEdge(next, gesture.id);
    },
    pan: finishPan,
    move: finishMove,
    rig: finishRig,
    erase: (gesture) => {
      commitEraseGesture(gestureContext(), gesture);
      state.setDraft(null);
    },
    marquee: (gesture) => commitMarqueeGesture(gestureContext(), gesture),
    draw: (gesture) => {
      showSnap(NO_HITS);
      commitDrawGesture(gestureContext(), gesture);
    },
  };
  const finishGesture = <K extends Gesture["kind"]>(
    kind: K,
    gesture: GestureOf[K],
    event: ReactPointerEvent<HTMLDivElement>,
    notify: (text: string) => void,
  ): void => gestureFinishers[kind](gesture, event, notify);

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>, notify: (text: string) => void): void => {
    touchesRef.current.delete(event.pointerId);
    const gesture = gestureRef.current;
    if (!gesture) return;
    if (gesture.kind === "pinch" && !gesture.ids.includes(event.pointerId)) return;
    if (pendingMoveRef.current) flushGestureMove();
    gestureFrame.cancel();
    capturedPointerRef.current = null;
    beginGesture(null);
    finishGesture(gesture.kind, gesture, event, notify);
  };

  const noteHeadDown = (id: string, event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || spaceHeld) return;
    const gesture = buildNoteMoveGesture(
      state.present(),
      targets,
      worldRef.current,
      id,
      screenToWorld(cameraRef.current, localPoint(event)),
      event.shiftKey,
    );
    if (!gesture) return;
    event.preventDefault();
    capturePointer(event.pointerId);
    beginGesture(gesture);
  };
  const noteHeadRef = useRef(noteHeadDown);
  noteHeadRef.current = noteHeadDown;
  const onNoteHead = useCallback(
    (id: string, event: ReactPointerEvent<HTMLDivElement>) => noteHeadRef.current(id, event),
    [],
  );

  const noteResizeDown = (
    id: string,
    edge: NoteResizeEdge,
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    if (event.button !== 0 || spaceHeld) return;
    const gesture = buildNoteResizeGesture(
      state.present(),
      worldRef.current,
      id,
      edge,
      screenToWorld(cameraRef.current, localPoint(event)),
    );
    if (!gesture) return;
    event.preventDefault();
    event.stopPropagation();
    capturePointer(event.pointerId);
    beginGesture(gesture);
  };
  const noteResizeRef = useRef(noteResizeDown);
  noteResizeRef.current = noteResizeDown;
  const onNoteResize = useCallback(
    (id: string, edge: NoteResizeEdge, event: ReactPointerEvent<HTMLDivElement>) =>
      noteResizeRef.current(id, edge, event),
    [],
  );

  const onTextDone = (raw: string | null): void => {
    const draft = textDraft;
    setTextDraft(null);
    commitTextDraft(gestureContext(), draft, raw);
  };

  const onContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!isEditableTarget(event.target)) event.preventDefault();
  }, []);

  return {
    rigActive,
    snapHits,
    abortGestureRef,
    onPointerDown,
    onPointerMove,
    shortcutRef,
    onPointerUp,
    onPointerCancel,
    onContextMenu,
    onRigHandle,
    onNoteHead,
    onNoteResize,
    onTextDone,
  };
}
