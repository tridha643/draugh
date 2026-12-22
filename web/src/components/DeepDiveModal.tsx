import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type ReactElement,
  type RefObject,
  type SetStateAction,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import { portalTarget } from "../host";
import { findTrustedSourceFrame, isTrustedBridgeEvent, parseBridgeMessage, runBridgeMessage, type ResolvedAnchor } from "../engine/bridge";
import { cardSandboxOrigin, sandboxUrl, type DeskClient, type Revision } from "../engine/server-sync/deskClient";
import { cardNeighborhood, type CardNeighborhood, type OrderedCard } from "../engine/cardOrder";
import { boxTransform, canDiveInk, containBox, diveImageStroke, diveKeyAction, diveStroke, type DiveKeyAction } from "../engine/diveInk";
import { withPalette } from "../engine/fallbackBoard";
import {
  anchorSamplePoint,
  buildSectionAnchor,
  resolveShapeForDeepDive,
  watchListsByCard,
  type CardAnchorLayout,
  type WatchedAnchor,
} from "../engine/sectionAnchor";
import type { Card, ImageContent, InkPoint, InkShape, SectionAnchor } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import type { Palette } from "../../../src/domain/board-values";
import { borrowLiveFrame, canBorrowLiveFrame, currentCardScrollTop, resolveCardAnchor, restorePropsPreview } from "../primitives/ArtifactCard";
import { cardImageWorldBox, isOpenableImage, useImageContent } from "../primitives/ImageCard";
import { useXPost, XReader } from "../primitives/XPostCard";
import { InkShapeView } from "../primitives/InkLayer";
import { ShareMenu } from "./CardMenus";
import { CardPickerMenu } from "./CardNavigator";
import { PEN_SIZE, PenSurface, useRedPen, useVisitStrokes, type PenState } from "./DeepDivePen";
import { CompareBar, CompareLayers, RevisionControls, useCompareSplit, useRevisionView, type CompareSplit, type RevisionView } from "./DeepDiveRevisions";
import { Icon, IconButton } from "./icons";
import { useDeferredClose } from "./motion";

type ViewportMode = "desktop" | "mobile";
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

type DiveKind = "x-post" | "image" | "frame";
const diveKindOf = (card: Card): DiveKind => (card.kind === "x-post" ? "x-post" : card.kind === "image" ? "image" : "frame");
const URL_NOUN = { "x-post": "post", image: "image", frame: "artifact" } as const satisfies Record<DiveKind, string>;

/** What Share hands out: the post on X, an openable image's own URL, else the artifact's sandbox URL at the shown revision. */
function shareUrlOf(card: Card, kind: DiveKind, image: ImageContent | undefined, palette: Palette, revSha: string | undefined): string {
  const xUrl = kind === "x-post" ? (card.x?.url ?? `https://x.com/i/status/${card.id.replace(/^x-/, "")}`) : undefined;
  const imageUrl = kind === "image" && image && isOpenableImage(image.url) ? image.url : undefined;
  return xUrl ?? imageUrl ?? sandboxUrl(card, palette, revSha);
}

type ImageLayout = { readonly from: Bounds; readonly to: Bounds };

/** The picture as painted in Deep Dive (px inside the artifact) and on the board card (world units). */
function useImageLayout(card: Card, isImage: boolean, imgRef: RefObject<HTMLImageElement | null>) {
  const [imageLayout, setImageLayout] = useState<ImageLayout | null>(null);
  const measureImage = useCallback((): ImageLayout | null => {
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
  return { imageLayout, measureImage };
}

/** Canvas ink anchored to this card: what the live document watches, and where each shape lands in Deep Dive. */
function useAnchoredInk({
  anchoredInk,
  card,
  isImage,
  borrowedStage,
  anchorLayout,
  ownAnchorLayout,
}: {
  readonly anchoredInk: readonly InkShape[] | undefined;
  readonly card: Card;
  readonly isImage: boolean;
  readonly borrowedStage: boolean;
  readonly anchorLayout: CardAnchorLayout | undefined;
  readonly ownAnchorLayout: CardAnchorLayout | undefined;
}) {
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
  return { watchedAnchors, resolvedDiveInk, imageInk };
}
type AnchoredInk = ReturnType<typeof useAnchoredInk>;

/** A pointer down outside the card switcher closes its menu. */
function useSwitcherDismiss(pickerOpen: boolean, switcherRef: RefObject<HTMLDivElement | null>, setPickerOpen: (open: boolean) => void): void {
  useEffect(() => {
    if (!pickerOpen) return;
    const onPointer = (e: PointerEvent): void => {
      if (switcherRef.current && e.target instanceof Node && !switcherRef.current.contains(e.target)) setPickerOpen(false);
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [pickerOpen]);
}

interface DiveActions {
  readonly close: () => void;
  readonly closePicker: () => void;
  readonly navigateTo: (nextId: string) => void;
  readonly goBack: () => void;
  readonly undoStroke: () => boolean;
  readonly scrollArtifact: (dy: number) => void;
  readonly pickerOpen: boolean;
  readonly nav: CardNeighborhood;
}

/** Back, scroll, or a step to a neighboring card; Undo and Escape are handled before this. */
function runDiveAction(a: DiveActions, action: Exclude<DiveKeyAction, "undo">): void {
  const step = { prev: a.nav.prev, next: a.nav.next, parent: a.nav.parent, child: a.nav.children[0] ?? null };
  if (action === "back") a.goBack();
  else if (action === "scroll-up" || action === "scroll-down") a.scrollArtifact(action === "scroll-up" ? -KEY_SCROLL_PX : KEY_SCROLL_PX);
  else {
    const target = step[action];
    if (target) a.navigateTo(target.card.id);
  }
}

/** Deep Dive's keys: Escape, card steps, back, undo and scrolling; plus Escape forwarded from inside the artifact. */
function useDiveKeys(actions: DiveActions, rootRef: RefObject<HTMLDivElement | null>, card: Card): void {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const diveExpectedOriginRef = useRef(cardSandboxOrigin(card));
  diveExpectedOriginRef.current = cardSandboxOrigin(card);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const a = actionsRef.current;
      if (e.key === "Escape") {
        if (a.pickerOpen) a.closePicker();
        else a.close();
        return;
      }
      // A text field or the open card menu owns its own arrows and brackets.
      const action = diveKeyAction(e, isTextEntry(e.target) || a.pickerOpen);
      if (action === null) return;
      if (action === "undo") {
        if (a.undoStroke()) e.preventDefault();
        return;
      }
      e.preventDefault();
      runDiveAction(a, action);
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
}

/** Previous / title (opens the card menu) / next when the board has several cards, else the plain title. */
function DiveTitle({
  card,
  ordered,
  openMarks,
  nav,
  pickerOpen,
  setPickerOpen,
  switcherRef,
  navigateTo,
}: {
  readonly card: Card;
  readonly ordered: readonly OrderedCard[];
  readonly openMarks: ReadonlyMap<string, number> | undefined;
  readonly nav: CardNeighborhood;
  readonly pickerOpen: boolean;
  readonly setPickerOpen: Dispatch<SetStateAction<boolean>>;
  readonly switcherRef: RefObject<HTMLDivElement | null>;
  readonly navigateTo: (nextId: string) => void;
}): ReactElement {
  if (nav.total <= 1) {
    return (
      <h2 className="dive-title" title={card.title}>
        {card.title}
      </h2>
    );
  }
  return (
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
  );
}

/** Viewport switch (live artifacts), the red pen and its undo, Share, and Close. */
function DiveTools({
  kind,
  viewport,
  setViewport,
  pen,
  card,
  client,
  shareUrl,
  onNotify,
  onClose,
}: {
  readonly kind: DiveKind;
  readonly viewport: ViewportMode;
  readonly setViewport: (mode: ViewportMode) => void;
  /** Null when this viewer cannot draw on this card. */
  readonly pen: PenState | null;
  readonly card: Card;
  readonly client: DeskClient;
  readonly shareUrl: string;
  readonly onNotify: (text: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <div className="dive-tools">
      {kind === "frame" && (
        <>
          <IconButton icon="desktop" label="Desktop viewport" active={viewport === "desktop"} onClick={() => setViewport("desktop")} />
          <IconButton icon="mobile" label="Mobile viewport" active={viewport === "mobile"} onClick={() => setViewport("mobile")} />
          <span className="dock-rule" aria-hidden="true" />
        </>
      )}
      {pen && (pen.on || pen.undoable > 0) && <IconButton icon="undo" label="Undo stroke (⌘Z)" disabled={pen.undoable === 0} onClick={pen.onUndo} />}
      {pen && <IconButton icon="redpen" label={pen.on ? "Stop drawing" : "Red pen"} active={pen.on} className="icon-btn--pen" onClick={pen.onToggle} />}
      <ShareMenu card={card} client={client} getShareUrl={() => shareUrl} urlNoun={URL_NOUN[kind]} png={kind === "frame" && !card.srcdoc} onNotify={onNotify} />
      <span data-dive-close="">
        <IconButton icon="close" label="Close (Esc)" onClick={onClose} />
      </span>
    </div>
  );
}

/** Board ink pinned to the artifact's DOM sections, and ink drawn on the picture mapped back into Deep Dive. */
function AnchoredInkLayers({ ink, imageLayout }: { readonly ink: AnchoredInk; readonly imageLayout: ImageLayout | null }): ReactElement {
  const { resolvedDiveInk, imageInk } = ink;
  return (
    <>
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
    </>
  );
}

/** The card itself (X reader, picture, or live artifact) under its comparison, anchored ink, and red pen. */
function DiveArtifact({
  artifactRef,
  kind,
  card,
  palette,
  image,
  imgRef,
  onImageLayout,
  view,
  split,
  ink,
  imageLayout,
  stage,
  pen,
}: {
  readonly artifactRef: RefObject<HTMLDivElement | null>;
  readonly kind: DiveKind;
  readonly card: Card;
  readonly palette: Palette;
  readonly image: ImageContent | undefined;
  readonly imgRef: RefObject<HTMLImageElement | null>;
  readonly onImageLayout: () => void;
  readonly view: RevisionView;
  readonly split: CompareSplit;
  readonly ink: AnchoredInk;
  readonly imageLayout: ImageLayout | null;
  readonly stage: Pick<Parameters<typeof Stage>[0], "onOwnAnchorLayout" | "onBorrowedChange" | "onPrompt" | "resolverRef">;
  readonly pen: PenState | null;
}): ReactElement {
  const { compare } = view;
  return (
    <div ref={artifactRef} className="dive-artifact" data-compare={compare !== null || undefined} data-kind={kind}>
      {kind === "x-post" && <XStage card={card} />}
      {kind === "image" && <ImageStage card={card} image={image} imgRef={imgRef} onLayout={onImageLayout} />}
      {kind === "frame" && (
        <Stage
          key={compare ? "compare-" + compare.baseline.sha : "single"}
          card={card}
          palette={palette}
          revSha={view.rev?.sha ?? null}
          latest={view.stageLatest}
          watchedAnchors={ink.watchedAnchors}
          {...stage}
        />
      )}
      {compare && <CompareLayers card={card} palette={palette} baseline={compare.baseline} split={split} />}
      <AnchoredInkLayers ink={ink} imageLayout={imageLayout} />
      <PenSurface pen={pen} />
    </div>
  );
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
  const kind = diveKindOf(card);
  const isImage = kind === "image";
  const isFrame = kind === "frame";
  const view = useRevisionView(client, card, isFrame && !card.srcdoc);
  const split = useCompareSplit();
  const [reverting, setReverting] = useState(false);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [penOn, setPenOn] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [borrowedStage, setBorrowedStage] = useState(false);
  const [ownAnchorLayout, setOwnAnchorLayout] = useState<CardAnchorLayout | undefined>(undefined);

  const image = useImageContent(card);
  const canPen = canDiveInk(card) && !client.readonly;

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const artifactRef = useRef<HTMLDivElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const ownResolverRef = useRef<AnchorResolver | null>(null);

  const strokes = useVisitStrokes(card.id, onMark, onUndoStroke);
  const { imageLayout, measureImage } = useImageLayout(card, isImage, imgRef);
  const ink = useAnchoredInk({ anchoredInk, card, isImage, borrowedStage, anchorLayout, ownAnchorLayout });

  /** One stroke off the pen: board ink right away, then pinned to the DOM section under it once the document answers. */
  const addStroke = (points: InkPoint[]): void => {
    const id = newStrokeId();
    const seed = Math.floor(Math.random() * 2 ** 31);
    const onImage = isImage ? measureImage() : null;
    if (isImage && !onImage) return;
    const scrollTop = borrowedStage ? currentCardScrollTop(card.id) : (ownAnchorLayout?.scrollTop ?? 0);
    const shape = onImage ? diveImageStroke(card.id, points, onImage.from, onImage.to, id, seed, PEN_SIZE) : diveStroke(card, points, scrollTop, id, seed, PEN_SIZE);
    onStroke(shape);
    strokes.add(id);
    if (shape.sectionAnchor) pinStroke(shape, id);
  };
  /** Asks the document which DOM section sits under a fresh stroke, and re-anchors the stroke there once it answers. */
  const pinStroke = (shape: InkShape, id: string): void => {
    const host = artifactRef.current;
    const sample = anchorSamplePoint(shape, { ...card.frame, w: host?.clientWidth || card.frame.w, h: host?.clientHeight || card.frame.h });
    const resolving = borrowedStage ? resolveCardAnchor(card.id, sample) : (ownResolverRef.current?.(sample) ?? Promise.resolve(null));
    void resolving.then((res) => {
      if (!res?.selector || !res.rect) return;
      onStrokeAnchor(id, card.id, buildSectionAnchor(shape, card.frame, { selector: res.selector, textSnippet: res.textSnippet, rect: res.rect, scrollTop: res.scrollTop }));
    });
  };
  const pen = useRedPen(penOn && canPen, addStroke);

  const penState: PenState | null = canPen ? { ...pen, on: penOn, undoable: strokes.undoable, onToggle: () => setPenOn((v) => !v), onUndo: () => void strokes.undo() } : null;

  const nav = cardNeighborhood(ordered, card.id);
  const shareUrl = shareUrlOf(card, kind, image, palette, view.rev?.sha);

  const navigateTo = (nextId: string, pushHistory = true): void => {
    if (nextId === card.id) return;
    if (pushHistory) setHistory((h) => (h.at(-1) === card.id ? h : [...h.slice(-24), card.id]));
    view.reset();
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

  useFocusTrap(rootRef);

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

  useSwitcherDismiss(pickerOpen, switcherRef, setPickerOpen);
  useDiveKeys(
    {
      close,
      closePicker: () => setPickerOpen(false),
      navigateTo,
      goBack,
      undoStroke: strokes.undo,
      scrollArtifact,
      pickerOpen,
      nav,
    },
    rootRef,
    card,
  );

  const modal = (
    <div ref={rootRef} className="dive" role="dialog" aria-modal="true" aria-label={`${card.title} deep dive`} data-leaving={leaving || undefined} inert={leaving}>
      <div className="dive-backdrop" onClick={close} />
      <div className="dive-panel" data-viewport={viewport}>
        <header className="dive-head">
          {history.length > 0 && <IconButton icon="back" label="Back to previous card (Alt+←)" onClick={goBack} />}
          <DiveTitle card={card} ordered={ordered} openMarks={openMarks} nav={nav} pickerOpen={pickerOpen} setPickerOpen={setPickerOpen} switcherRef={switcherRef} navigateTo={navigateTo} />
          <RevisionControls view={view} isFrame={isFrame} online={client.online} reverting={reverting} onRevert={revert} />
          <span className="dive-spacer" />
          <DiveTools
            kind={kind}
            viewport={viewport}
            setViewport={setViewport}
            pen={penState}
            card={card}
            client={client}
            shareUrl={shareUrl}
            onNotify={onNotify}
            onClose={close}
          />
        </header>
        {view.compare && <CompareBar pair={view.compare} split={split} />}
        <div ref={stageRef} className="dive-stage" onWheel={onStageWheel}>
          <DiveArtifact
            artifactRef={artifactRef}
            kind={kind}
            card={card}
            palette={palette}
            image={image}
            imgRef={imgRef}
            onImageLayout={() => void measureImage()}
            view={view}
            split={split}
            ink={ink}
            imageLayout={imageLayout}
            stage={{ onOwnAnchorLayout: setOwnAnchorLayout, onBorrowedChange: setBorrowedStage, onPrompt: (text) => onPrompt(card.id, text), resolverRef: ownResolverRef }}
            pen={penState}
          />
        </div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? modal : createPortal(modal, portalTarget());
});
