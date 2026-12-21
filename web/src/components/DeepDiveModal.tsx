import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import { portalTarget } from "../host";
import { findTrustedSourceFrame, isTrustedBridgeEvent, parseBridgeMessage, runBridgeMessage, type ResolvedAnchor } from "../engine/bridge";
import { cardSandboxOrigin, isCommitSha, sandboxUrl, type DeskClient, type Revision } from "../engine/boardSync";
import { cardNeighborhood, type OrderedCard } from "../engine/cardOrder";
import { boxTransform, canDiveInk, containBox, diveImageStroke, diveKeyAction, diveStroke } from "../engine/diveInk";
import { withPalette } from "../engine/fallbackBoard";
import {
  anchorSamplePoint,
  buildSectionAnchor,
  resolveShapeForDeepDive,
  watchListsByCard,
  type CardAnchorLayout,
  type WatchedAnchor,
} from "../engine/sectionAnchor";
import type { Bounds, Card, ImageContent, InkPoint, InkShape, Palette, Point, SectionAnchor } from "../types";
import { borrowLiveFrame, canBorrowLiveFrame, currentCardScrollTop, resolveCardAnchor, restorePropsPreview } from "../primitives/ArtifactCard";
import { cardImageWorldBox, isOpenableImage, useImageContent } from "../primitives/ImageCard";
import { useXPost, XReader } from "../primitives/XPostCard";
import { InkShapeView, strokePath } from "../primitives/InkLayer";
import { ShareMenu } from "./CardMenus";
import { CardPickerMenu } from "./CardNavigator";
import { Icon, IconButton } from "./icons";
import { useDeferredClose } from "./motion";

type ViewportMode = "desktop" | "mobile";
const PEN_SIZE = 5;
const FOCUSABLE = "button:not([disabled]), input[type=range], a[href], video[controls]";
/** How far ArrowUp / ArrowDown scroll the artifact. */
const KEY_SCROLL_PX = 80;
const ANCHOR_TIMEOUT_MS = 400;

type AnchorResolver = (point: Point) => Promise<ResolvedAnchor | null>;

const isTextEntry = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));

const newStrokeId = (): string => `ink-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

/**
 * Modal focus: moves to Close on open, Tab cycles through the dialog's own controls (never the page behind,
 * never into the artifact, which takes focus by click), and focus returns to whatever opened it on close.
 */
function useFocusTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("[data-dive-close] button")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => {
      const stops = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = stops[0];
      const last = stops.at(-1);
      if (e.key !== "Tab" || !first || !last) return;
      const at = document.activeElement;
      const inside = at instanceof HTMLElement && stops.includes(at);
      if (inside && at !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [ref]);
}

interface DeepDiveModalProps {
  readonly card: Card;
  readonly ordered: readonly OrderedCard[];
  readonly openMarks?: ReadonlyMap<string, number>;
  /** Canvas shapes anchored to DOM sections of this card; rendered live over the Deep Dive artifact. */
  readonly anchoredInk?: readonly InkShape[];
  /** Live anchor layout reported by the borrowed canvas iframe. */
  readonly anchorLayout?: CardAnchorLayout;
  readonly palette: Palette;
  readonly client: DeskClient;
  readonly onNavigate: (cardId: string) => void;
  readonly onClose: () => void;
  /** A red-pen stroke finished: board ink in world coordinates, to commit as one undoable step. */
  readonly onStroke: (shape: InkShape) => void;
  /** The DOM section under a stroke resolved, upgrading its document anchor in place. */
  readonly onStrokeAnchor: (shapeId: string, cardId: string, anchor: SectionAnchor) => void;
  /** Undo in Deep Dive: one stroke of this visit comes back off the board. */
  readonly onUndoStroke: (shapeId: string) => void;
  /** Leaving a card: the strokes drawn on it this visit go to the agent as one red-pen mark. */
  readonly onMark: (cardId: string, shapeIds: readonly string[]) => void;
  /** An earlier revision shown in its own iframe called `sendPrompt(text)`. */
  readonly onPrompt: (cardId: string, text: string) => void;
  /** One-line outcome of a share, export, or revert. */
  readonly onNotify: (text: string) => void;
  /** A revert landed; our own write is not echoed over SSE, so the board must refetch. */
  readonly onReverted: () => void;
}

/** Revisions oldest → newest (`v1 … vN`), keyed by `card.id:card.rev` so switching cards never flashes stale pills. */
function useRevisions(client: DeskClient, card: Card): Revision[] {
  const key = `${card.id}:${card.rev}`;
  const [state, setState] = useState<{ key: string; revs: Revision[] }>({ key: "", revs: [] });
  useEffect(() => {
    let alive = true;
    void client.cardHistory(card).then((revs) => {
      if (alive) setState({ key, revs });
    });
    return () => {
      alive = false;
    };
  }, [client, card.id, card.rev, key]);
  return state.key === key ? state.revs : [];
}

/** Full-stage X reader: byline, full text, media, quote, and the whole X Article as formatted Markdown. */
function XStage({ card }: { readonly card: Card }): ReactElement {
  const post = useXPost(card);
  return <div className="dive-x">{post ? <XReader post={post} full /> : <p className="x-pending">{post === null ? "Couldn’t load this post." : `Loading ${card.title}…`}</p>}</div>;
}

/** Full-stage image: the picture at its own size inside the stage, its caption, and a way to the full asset. */
function ImageStage({
  card,
  image,
  imgRef,
  onLayout,
}: {
  readonly card: Card;
  readonly image: ImageContent | undefined;
  readonly imgRef: RefObject<HTMLImageElement | null>;
  readonly onLayout: () => void;
}): ReactElement {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!image) return <p className="x-pending">Loading {card.title}…</p>;
  const broken = failedUrl === image.url;
  const openable = !broken && isOpenableImage(image.url);
  return (
    <figure className="dive-image">
      <div className="dive-image__frame">
        {broken ? (
          <p className="image-card__missing">Image unavailable — the asset may have been removed.</p>
        ) : (
          <img
            ref={imgRef}
            className="dive-image__img"
            src={image.url}
            alt={image.alt || image.caption || card.title}
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={onLayout}
            onError={() => setFailedUrl(image.url)}
          />
        )}
      </div>
      {(image.caption || openable) && (
        <figcaption className="dive-image__foot">
          <span className="dive-image__caption">{image.caption}</span>
          {openable && (
            <button type="button" className="dive-image__open" onClick={() => window.open(image.url, "_blank", "noopener,noreferrer")}>
              <Icon name="external" size={14} />
              Open full image
            </button>
          )}
        </figcaption>
      )}
    </figure>
  );
}

/** Latest revision borrows the board's live iframe (state intact); older revisions or no moveBefore get their own. */
function Stage({
  card,
  palette,
  revSha,
  latest,
  watchedAnchors,
  onOwnAnchorLayout,
  onBorrowedChange,
  onPrompt,
  resolverRef,
}: {
  card: Card;
  palette: Palette;
  revSha: string | null;
  latest: boolean;
  watchedAnchors: readonly WatchedAnchor[];
  onOwnAnchorLayout: (layout: CardAnchorLayout) => void;
  onBorrowedChange: (borrowed: boolean) => void;
  onPrompt: (text: string) => void;
  /** Asks this Stage's own iframe which DOM section sits under a point; unset while the board's live iframe is borrowed. */
  resolverRef: MutableRefObject<AnchorResolver | null>;
}): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageKey = `${card.id}:${latest ? "live" : "rev"}`;
  const [outcome, setOutcome] = useState<{ readonly key: string; readonly borrowed: boolean } | null>(null);
  const ownRef = useRef<HTMLIFrameElement>(null);
  const watchedRef = useRef(watchedAnchors);
  watchedRef.current = watchedAnchors;
  const ownRectsRef = useRef<CardAnchorLayout["rects"]>({});
  const onOwnAnchorLayoutRef = useRef(onOwnAnchorLayout);
  onOwnAnchorLayoutRef.current = onOwnAnchorLayout;
  const onPromptRef = useRef(onPrompt);
  onPromptRef.current = onPrompt;
  const expectedOriginRef = useRef(cardSandboxOrigin(card));
  expectedOriginRef.current = cardSandboxOrigin(card);
  const pendingAnchorsRef = useRef(new Map<string, (res: ResolvedAnchor | null) => void>());

  useEffect(() => {
    const pending = pendingAnchorsRef.current;
    let nextRequest = 1;
    resolverRef.current = (point) => {
      const win = ownRef.current?.contentWindow;
      if (!win) return Promise.resolve(null);
      const requestId = `dive-anc-${nextRequest++}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          resolve(null);
        }, ANCHOR_TIMEOUT_MS);
        pending.set(requestId, (res) => {
          clearTimeout(timer);
          resolve(res);
        });
        win.postMessage({ type: "desk:resolve-anchor", requestId, x: point.x, y: point.y }, "*");
      });
    };
    return () => {
      resolverRef.current = null;
    };
  }, [resolverRef]);

  // Check synchronously before mount so borrowing a live iframe never mounts and aborts a throwaway fallback iframe.
  const borrowed = latest && (outcome?.key === stageKey ? outcome.borrowed : canBorrowLiveFrame(card.id));

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!latest || !host) {
      setOutcome({ key: stageKey, borrowed: false });
      onBorrowedChange(false);
      return;
    }
    const restore = borrowLiveFrame(card.id, host);
    const isBorrowed = restore !== null;
    setOutcome({ key: stageKey, borrowed: isBorrowed });
    onBorrowedChange(isBorrowed);
    return () => {
      restore?.();
      onBorrowedChange(false);
    };
  }, [card.id, latest, stageKey, onBorrowedChange]);

  useEffect(() => {
    if (borrowed) return;
    ownRef.current?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors: watchedAnchors }, "*");
  }, [borrowed, watchedAnchors]);

  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      const fromOwn = isTrustedBridgeEvent(e, ownRef.current, expectedOriginRef.current);
      const msg = fromOwn ? parseBridgeMessage(e.data) : null;
      if (!msg) return;
      if (msg.kind === "anchor-rects") {
        ownRectsRef.current = msg.rects;
        onOwnAnchorLayoutRef.current({ scrollTop: msg.scrollTop, rects: msg.rects });
      } else if (msg.kind === "scroll-state") {
        onOwnAnchorLayoutRef.current({ scrollTop: msg.top, rects: ownRectsRef.current });
      } else if (msg.kind === "anchor-resolved") {
        const done = pendingAnchorsRef.current.get(msg.requestId);
        pendingAnchorsRef.current.delete(msg.requestId);
        done?.(msg);
      } else if (msg.kind === "prompt") {
        onPromptRef.current(msg.text);
      } else {
        runBridgeMessage(msg, () => undefined);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const showOwn = !borrowed;
  const srcdoc = card.srcdoc ? withPalette(card.srcdoc, palette) : undefined;
  return (
    <div ref={hostRef} className="dive-frame-host">
      {showOwn && (
        <iframe
          key={`${card.id}:${latest ? "live" : (revSha ?? "live")}`}
          ref={ownRef}
          className="artifact-frame artifact-frame--live"
          title={card.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={srcdoc ? undefined : sandboxUrl(card, palette, latest ? undefined : (revSha ?? undefined))}
          srcDoc={srcdoc}
          onLoad={() => {
            if (latest) restorePropsPreview(card, ownRef.current);
            if (watchedRef.current.length > 0) {
              ownRef.current?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors: watchedRef.current }, "*");
            }
          }}
        />
      )}
    </div>
  );
}

/** The live stroke under the pen: drawn straight into one `<path>`, handed to `onStroke` on release. */
function useRedPen(active: boolean, onStroke: (points: InkPoint[]) => void) {
  const draftPathRef = useRef<SVGPathElement>(null);
  const draftPointsRef = useRef<InkPoint[] | null>(null);
  const rafRef = useRef<number | null>(null);

  const flushDraft = () => {
    rafRef.current = null;
    const el = draftPathRef.current;
    const pts = draftPointsRef.current;
    if (!el) return;
    if (!pts || pts.length === 0) {
      el.removeAttribute("d");
      return;
    }
    const d = strokePath(pts, PEN_SIZE);
    if (d) el.setAttribute("d", d);
  };

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const local = (e: ReactPointerEvent<SVGSVGElement>): InkPoint => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top, e.pressure || 0.5];
  };

  const end = (): InkPoint[] | null => {
    const pts = draftPointsRef.current;
    draftPointsRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    draftPathRef.current?.removeAttribute("d");
    return pts;
  };

  const handlers = active
    ? {
        onPointerDown: (e: ReactPointerEvent<SVGSVGElement>) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draftPointsRef.current = [local(e)];
          flushDraft();
        },
        onPointerMove: (e: ReactPointerEvent<SVGSVGElement>) => {
          const pts = draftPointsRef.current;
          if (!pts) return;
          pts.push(local(e));
          if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushDraft);
        },
        onPointerUp: () => {
          const pts = end();
          if (pts && pts.length > 1) onStroke(pts);
        },
        onPointerCancel: () => void end(),
      }
    : {};
  return { draftPathRef, handlers };
}

/** Pure human Artifact Deep Dive: one 44px header (switcher, revisions, tools) over the live artifact and a red pen. */
export const DeepDiveModal = memo(function DeepDiveModal({
  card,
  ordered,
  openMarks,
  anchoredInk,
  anchorLayout,
  palette,
  client,
  onNavigate,
  onClose,
  onStroke,
  onStrokeAnchor,
  onUndoStroke,
  onMark,
  onPrompt,
  onNotify,
  onReverted,
}: DeepDiveModalProps): ReactElement {
  const revisions = useRevisions(client, card);
  // Keyed by card and `rev`, so a revert (a new revision) or another card lands back on the latest.
  const [revPick, setRevPick] = useState<{ readonly key: string; readonly index: number } | null>(null);
  const revKey = `${card.id}:${card.rev}`;
  const revIndex = revPick?.key === revKey ? revPick.index : null;
  const [compareKey, setCompareKey] = useState<string | null>(null);
  const [difference, setDifference] = useState(true);
  const split = useRef(50);
  const earlierRef = useRef<HTMLIFrameElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const moveSplit = (value: number) => {
    split.current = value;
    if (earlierRef.current) earlierRef.current.style.clipPath = `inset(0 ${100 - value}% 0 0)`;
    if (dividerRef.current) dividerRef.current.style.transform = `translateX(${value}%)`;
  };
  const [reverting, setReverting] = useState(false);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [penOn, setPenOn] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [borrowedStage, setBorrowedStage] = useState(false);
  const [ownAnchorLayout, setOwnAnchorLayout] = useState<CardAnchorLayout | undefined>(undefined);

  const isX = card.kind === "x-post";
  const isImage = card.kind === "image";
  const isFrame = !isX && !isImage;
  const image = useImageContent(card);
  const canPen = canDiveInk(card) && !client.readonly;

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const artifactRef = useRef<HTMLDivElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const revsRef = useRef<HTMLElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const ownResolverRef = useRef<AnchorResolver | null>(null);

  /** Strokes drawn on this card during this visit and still on the board: what Undo takes back and the mark carries. */
  const sessionRef = useRef<string[]>([]);
  const [undoable, setUndoable] = useState(0);
  const onMarkRef = useRef(onMark);
  onMarkRef.current = onMark;
  // Leaving the card by any road (another card, Close, Escape, the card being deleted) sends this visit's strokes once.
  useEffect(() => {
    const drawn: string[] = [];
    sessionRef.current = drawn;
    setUndoable(0);
    return () => {
      if (drawn.length > 0) onMarkRef.current(card.id, drawn);
    };
  }, [card.id]);

  /** The picture as painted in Deep Dive (px inside the artifact) and on the board card (world units). */
  const [imageLayout, setImageLayout] = useState<{ readonly from: Bounds; readonly to: Bounds } | null>(null);
  const measureImage = useCallback((): { readonly from: Bounds; readonly to: Bounds } | null => {
    const img = imgRef.current;
    const to = img && img.naturalWidth > 0 ? cardImageWorldBox(card) : null;
    // Offsets, not client rects: they ignore the panel's opening scale, so a picture that loads mid-animation still measures true.
    const next = img && to ? { from: containBox({ x: img.offsetLeft, y: img.offsetTop, w: img.offsetWidth, h: img.offsetHeight }, { w: img.naturalWidth, h: img.naturalHeight }), to } : null;
    setImageLayout(next);
    return next;
  }, [card]);
  const measureImageRef = useRef(measureImage);
  measureImageRef.current = measureImage;
  useEffect(() => {
    if (!isImage) return;
    const onResize = (): void => void measureImageRef.current();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [isImage]);

  const watchedAnchors = useMemo(() => (anchoredInk ? watchListsByCard(anchoredInk).get(card.id) ?? [] : []), [anchoredInk, card.id]);
  // Until the borrowed document reports its first layout, its scroll offset alone keeps fresh strokes where they were drawn.
  const activeAnchorLayout = borrowedStage ? (anchorLayout ?? { scrollTop: currentCardScrollTop(card.id), rects: {} }) : ownAnchorLayout;
  const resolvedDiveInk = useMemo(() => {
    if (!anchoredInk || anchoredInk.length === 0) return [];
    const out: InkShape[] = [];
    for (const s of anchoredInk) {
      if (s.cardId !== card.id) continue;
      const resolved = resolveShapeForDeepDive(s, activeAnchorLayout);
      if (resolved) out.push(resolved);
    }
    return out;
  }, [anchoredInk, card.id, activeAnchorLayout]);
  const imageInk = useMemo(() => (isImage && anchoredInk ? anchoredInk.filter((s) => s.cardId === card.id) : []), [anchoredInk, card.id, isImage]);

  /** One stroke off the pen: board ink right away, then pinned to the DOM section under it once the document answers. */
  const addStroke = (points: InkPoint[]): void => {
    const id = newStrokeId();
    const seed = Math.floor(Math.random() * 2 ** 31);
    const onImage = isImage ? measureImage() : null;
    if (isImage && !onImage) return;
    const scrollTop = borrowedStage ? currentCardScrollTop(card.id) : (ownAnchorLayout?.scrollTop ?? 0);
    const shape = onImage ? diveImageStroke(card.id, points, onImage.from, onImage.to, id, seed, PEN_SIZE) : diveStroke(card, points, scrollTop, id, seed, PEN_SIZE);
    onStroke(shape);
    sessionRef.current.push(id);
    setUndoable(sessionRef.current.length);
    if (!shape.sectionAnchor) return;
    const host = artifactRef.current;
    const sample = anchorSamplePoint(shape, { ...card.frame, w: host?.clientWidth || card.frame.w, h: host?.clientHeight || card.frame.h });
    const resolving = borrowedStage ? resolveCardAnchor(card.id, sample) : (ownResolverRef.current?.(sample) ?? Promise.resolve(null));
    void resolving.then((res) => {
      if (!res?.selector || !res.rect) return;
      onStrokeAnchor(id, card.id, buildSectionAnchor(shape, card.frame, { selector: res.selector, textSnippet: res.textSnippet, rect: res.rect, scrollTop: res.scrollTop }));
    });
  };
  const pen = useRedPen(penOn && canPen, addStroke);

  const undoStroke = (): boolean => {
    const id = sessionRef.current.pop();
    if (id === undefined) return false;
    setUndoable(sessionRef.current.length);
    onUndoStroke(id);
    return true;
  };

  const nav = cardNeighborhood(ordered, card.id);
  const multiCard = nav.total > 1;
  const latestIndex = revisions.length - 1;
  const current = revIndex ?? latestIndex;
  const baseline = revisions[current === latestIndex ? current - 1 : current];
  const latest = revisions[latestIndex];
  const canCompare = isFrame && !card.srcdoc && baseline && latest && isCommitSha(baseline.sha) && isCommitSha(latest.sha);
  const comparing = canCompare && compareKey === revKey;
  const rev = comparing ? latest : revisions[current];
  const xUrl = isX ? (card.x?.url ?? `https://x.com/i/status/${card.id.replace(/^x-/, "")}`) : undefined;
  const imageUrl = isImage && image && isOpenableImage(image.url) ? image.url : undefined;
  const shareUrl = xUrl ?? imageUrl ?? sandboxUrl(card, palette, rev?.sha);

  // The picked revision stays in view however long the strip is.
  useLayoutEffect(() => {
    const strip = revsRef.current;
    const pill = strip?.querySelector<HTMLElement>("[data-active]");
    if (!strip || !pill) return;
    const pad = 12;
    if (pill.offsetLeft - pad < strip.scrollLeft) strip.scrollLeft = pill.offsetLeft - pad;
    else if (pill.offsetLeft + pill.offsetWidth + pad > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = pill.offsetLeft + pill.offsetWidth + pad - strip.clientWidth;
  }, [current, revisions.length]);

  const navigateTo = (nextId: string, pushHistory = true): void => {
    if (nextId === card.id) return;
    if (pushHistory) setHistory((h) => (h.at(-1) === card.id ? h : [...h.slice(-24), card.id]));
    setRevPick(null);
    setCompareKey(null);
    setPickerOpen(false);
    if (stageRef.current) stageRef.current.scrollTop = 0;
    onNavigate(nextId);
  };

  const goBack = (): void => {
    const prevId = history.at(-1);
    if (!prevId) return;
    setHistory((h) => h.slice(0, -1));
    navigateTo(prevId, false);
  };

  const [leaving, deferClose] = useDeferredClose();
  const close = (): void => deferClose(onClose);

  /** Scrolls the artifact: a live document scrolls itself over the bridge, the X reader and images scroll the stage. */
  const scrollArtifact = (dy: number): void => {
    if (!isFrame) return stageRef.current?.scrollBy({ top: dy });
    for (const frame of stageRef.current?.querySelectorAll("iframe") ?? []) {
      frame.contentWindow?.postMessage({ type: "desk:scroll", dy }, "*");
    }
  };

  const actionsRef = useRef({ close, navigateTo, goBack, undoStroke, scrollArtifact, pickerOpen, prev: nav.prev, next: nav.next, parent: nav.parent, firstChild: nav.children[0] ?? null });
  actionsRef.current = { close, navigateTo, goBack, undoStroke, scrollArtifact, pickerOpen, prev: nav.prev, next: nav.next, parent: nav.parent, firstChild: nav.children[0] ?? null };

  useFocusTrap(rootRef);

  const viewingOlder = revisions.length > 0 && current !== latestIndex;
  const canRevert = !comparing && isFrame && viewingOlder && rev !== undefined && client.online && isCommitSha(rev.sha);
  const revert = (target: Revision): void => {
    if (!window.confirm(`Revert “${card.title}” to ${target.label}?\n\nThis writes ${target.label}'s content as a new version. No history is lost.`)) return;
    setReverting(true);
    void client.revertCard(card.id, target.sha).then((ok) => {
      setReverting(false);
      onNotify(ok ? `Reverted ${card.title} to ${target.label}` : `Couldn’t revert to ${target.label}`);
      if (ok) onReverted();
    });
  };

  /** Forward wheel events that hit the stage margins (mobile viewport) or red-pen overlay into the iframe. */
  const onStageWheel = (e: ReactWheelEvent<HTMLDivElement>): void => {
    if (!isFrame || e.deltaY === 0) return;
    const pageH = stageRef.current?.clientHeight || window.innerHeight;
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * pageH : e.deltaY;
    scrollArtifact(dy);
  };

  useEffect(() => {
    if (!pickerOpen) return;
    const onPointer = (e: PointerEvent): void => {
      if (switcherRef.current && e.target instanceof Node && !switcherRef.current.contains(e.target)) setPickerOpen(false);
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [pickerOpen]);

  const diveExpectedOriginRef = useRef(cardSandboxOrigin(card));
  diveExpectedOriginRef.current = cardSandboxOrigin(card);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const a = actionsRef.current;
      if (e.key === "Escape") {
        if (a.pickerOpen) {
          setPickerOpen(false);
          return;
        }
        a.close();
        return;
      }
      // A text field or the open card menu owns its own arrows and brackets.
      const action = diveKeyAction(e, isTextEntry(e.target) || a.pickerOpen);
      if (action === null) return;
      const step = { prev: a.prev, next: a.next, parent: a.parent, child: a.firstChild };
      if (action === "undo") {
        if (a.undoStroke()) e.preventDefault();
        return;
      }
      e.preventDefault();
      if (action === "back") a.goBack();
      else if (action === "scroll-up" || action === "scroll-down") a.scrollArtifact(action === "scroll-up" ? -KEY_SCROLL_PX : KEY_SCROLL_PX);
      else {
        const target = step[action];
        if (target) a.navigateTo(target.card.id);
      }
    };
    // Escape pressed inside the artifact never reaches this window; its bridge forwards it as `desk:escape`.
    const onMessage = (e: MessageEvent): void => {
      const frames = [...(rootRef.current?.querySelectorAll("iframe") ?? [])];
      if (findTrustedSourceFrame(e, frames, diveExpectedOriginRef.current) !== null && parseBridgeMessage(e.data)?.kind === "escape") {
        actionsRef.current.close();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMessage);
    };
  }, []);

  const modal = (
    <div ref={rootRef} className="dive" role="dialog" aria-modal="true" aria-label={`${card.title} deep dive`} data-leaving={leaving || undefined} inert={leaving}>
      <div className="dive-backdrop" onClick={close} />
      <div className="dive-panel" data-viewport={viewport}>
        <header className="dive-head">
          {history.length > 0 && <IconButton icon="back" label="Back to previous card (Alt+←)" onClick={goBack} />}
          {multiCard && (
            <div ref={switcherRef} className="dive-switcher">
              <IconButton icon="prev" label="Previous card (← or [)" disabled={!nav.prev} onClick={() => nav.prev && navigateTo(nav.prev.card.id)} />
              <button
                type="button"
                className="dive-title-btn"
                title={card.title}
                aria-haspopup="menu"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((v) => !v)}
              >
                <span className="dive-title-btn__text">{card.title}</span>
                <span className="dive-title-btn__count">
                  {nav.index + 1}/{nav.total}
                </span>
                <Icon name="tuck" size={14} />
              </button>
              <IconButton icon="next" label="Next card (→ or ])" disabled={!nav.next} onClick={() => nav.next && navigateTo(nav.next.card.id)} />
              {pickerOpen && <CardPickerMenu ordered={ordered} activeId={card.id} openMarks={openMarks} onSelect={(id) => navigateTo(id)} onClose={() => setPickerOpen(false)} />}
            </div>
          )}
          {!multiCard && (
            <h2 className="dive-title" title={card.title}>
              {card.title}
            </h2>
          )}
          {isFrame && revisions.length > 0 && (
            <nav
              ref={revsRef}
              className="dive-revs"
              aria-label="Revisions"
              onWheel={(e) => {
                // A plain mouse wheel walks the strip sideways; a trackpad's own sideways swipe is left alone.
                if (e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
              }}
            >
              {revisions.map((r, i) => (
                <button
                  key={r.sha}
                  type="button"
                  className="rev-pill"
                  data-active={(comparing ? r === baseline : i === current) || undefined}
                  title={r.at ? `${r.label} · ${r.at}` : r.label}
                  aria-pressed={comparing ? r === baseline : i === current}
                  onClick={() => {
                    if (i === latestIndex) setCompareKey(null);
                    setRevPick({ key: revKey, index: i });
                  }}
                >
                  {r.label}
                </button>
              ))}
            </nav>
          )}
          {canCompare && (
            <button type="button" className="dive-revert dive-toggle" aria-pressed={comparing}
              title="Compare an earlier version with the latest" onClick={() => setCompareKey(comparing ? null : revKey)}>
              <Icon name={comparing ? "check" : "compare"} size={15} />{comparing ? "Done" : "Compare"}
            </button>
          )}
          {canRevert && (
            <button type="button" className="dive-revert" disabled={reverting} onClick={() => revert(rev)}>
              Revert to this version
            </button>
          )}
          <span className="dive-spacer" />
          <div className="dive-tools">
            {isFrame && (
              <>
                <IconButton icon="desktop" label="Desktop viewport" active={viewport === "desktop"} onClick={() => setViewport("desktop")} />
                <IconButton icon="mobile" label="Mobile viewport" active={viewport === "mobile"} onClick={() => setViewport("mobile")} />
                <span className="dock-rule" aria-hidden="true" />
              </>
            )}
            {canPen && (penOn || undoable > 0) && <IconButton icon="undo" label="Undo stroke (⌘Z)" disabled={undoable === 0} onClick={() => void undoStroke()} />}
            {canPen && <IconButton icon="redpen" label={penOn ? "Stop drawing" : "Red pen"} active={penOn} className="icon-btn--pen" onClick={() => setPenOn((v) => !v)} />}
            <ShareMenu card={card} client={client} getShareUrl={() => shareUrl} urlNoun={isX ? "post" : isImage ? "image" : "artifact"} png={isFrame && !card.srcdoc} onNotify={onNotify} />
            <span data-dive-close="">
              <IconButton icon="close" label="Close (Esc)" onClick={close} />
            </span>
          </div>
        </header>
        {comparing && (
          <div className="dive-compare">
            <div role="group" aria-label="Comparison mode">
              <button type="button" aria-pressed={difference} onClick={() => setDifference(true)}>Changes</button>
              <button type="button" aria-pressed={!difference} onClick={() => setDifference(false)}>Split</button>
            </div>
            <div className="dive-compare__pair">
              <span>{baseline.label}</span>
              {difference ? <span>Unchanged areas are black</span> :
                <input type="range" aria-label="Revision split" defaultValue={split.current} onChange={(event) => moveSplit(event.target.valueAsNumber)} />}
              <span>{latest.label}</span>
            </div>
          </div>
        )}
        <div ref={stageRef} className="dive-stage" onWheel={onStageWheel}>
          <div ref={artifactRef} className="dive-artifact" data-compare={comparing || undefined} data-kind={isX ? "x-post" : isImage ? "image" : "frame"}>
            {isX && <XStage card={card} />}
            {isImage && <ImageStage card={card} image={image} imgRef={imgRef} onLayout={() => void measureImage()} />}
            {isFrame && (
              <Stage
                key={comparing ? "compare-" + baseline.sha : "single"}
                card={card}
                palette={palette}
                revSha={rev?.sha ?? null}
                latest={!comparing && (revIndex === null || (revisions.length > 0 && current === latestIndex))}
                watchedAnchors={watchedAnchors}
                onOwnAnchorLayout={setOwnAnchorLayout}
                onBorrowedChange={setBorrowedStage}
                onPrompt={(text) => onPrompt(card.id, text)}
                resolverRef={ownResolverRef}
              />
            )}
            {comparing && (
              <>
                <iframe
                  key={baseline.sha}
                  ref={earlierRef}
                  className="dive-baseline"
                  title={`Earlier revision ${baseline.label}`}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  tabIndex={-1}
                  src={sandboxUrl(card, palette, baseline.sha)}
                  style={difference ? { mixBlendMode: "difference" } : { clipPath: `inset(0 ${100 - split.current}% 0 0)` }}
                />
                {!difference && <div ref={dividerRef} className="dive-divider" style={{ transform: `translateX(${split.current}%)` }} />}
              </>
            )}
            {resolvedDiveInk.length > 0 && (
              <svg className="dive-anchored-ink" aria-hidden="true">
                {resolvedDiveInk.map((s) => (
                  <InkShapeView key={s.id} shape={s} />
                ))}
              </svg>
            )}
            {imageLayout && imageInk.length > 0 && (
              <svg className="dive-anchored-ink" aria-hidden="true">
                <g transform={boxTransform(imageLayout.to, imageLayout.from)}>
                  {imageInk.map((s) => (
                    <InkShapeView key={s.id} shape={s} />
                  ))}
                </g>
              </svg>
            )}
            {canPen && (
              <svg className="dive-ink" data-pen={penOn || undefined} aria-hidden={!penOn} {...pen.handlers}>
                <path ref={pen.draftPathRef} />
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? modal : createPortal(modal, portalTarget());
});
