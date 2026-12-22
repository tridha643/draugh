import { createPortal } from "react-dom";
import { CardPropsPanel } from "../components/CardPropsPanel";
import type { CardProps, PropValues } from "../engine/cardProps";
import { memo, useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { paletteTarget } from "../host";
import { isTrustedBridgeEvent, moveNodePreserving, parseBridgeMessage, runBridgeMessage, supportsMoveBefore, type AnchorRect, type BridgeMessage, type PickedElement, type ResolvedAnchor } from "../engine/bridge";
import {
  cardPngUrl,
  cardSandboxOrigin,
  sandboxUrl,
  type DeskClient,
  type Revision,
} from "../engine/server-sync/deskClient";
import { withPalette } from "../engine/fallbackBoard";
import type { CardAnchorLayout, WatchedAnchor } from "../engine/sectionAnchor";
import { isOverflowing } from "../engine/sizing";
import type { Card } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import type { Point } from "../../../src/domain/geo";
import { RevisionMenu, ShareMenu } from "../components/CardMenus";
import { IconButton } from "../components/icons";

/**
 * Live iframes are created imperatively (React never re-parents them), so zooming, restacking and
 * LOD toggles never reload an artifact. Pointer events stay off (CSS) unless the card is engaged,
 * so drags and pen strokes are never swallowed by an iframe. The Deep Dive borrows the same element via Node.moveBefore.
 */
const liveFrames = new Map<string, HTMLIFrameElement>();
const frameMessages = new Map<MessageEventSource, (event: MessageEvent) => void>();
function dispatchFrameMessage(event: MessageEvent) {
  if (event.source) frameMessages.get(event.source)?.(event);
}

/** Last measured height of each card, under `heightKey`, since two Boards can hold the same card id. */
export const contentHeights = new Map<string, number>();
export const heightKey = (boardId: string, cardId: string): string => `${boardId}/${cardId}`;
const scrollStates = new Map<string, { top: number; max: number }>();
const anchorRectsByCard = new Map<string, Readonly<Record<string, AnchorRect | null>>>();
const watchedAnchorsByCard = new Map<string, readonly WatchedAnchor[]>();
const pendingAnchorResolvers = new Map<string, (res: ResolvedAnchor | null) => void>();
/** Cards whose live iframe shows an earlier revision; the Deep Dive must not borrow those as "latest". */
const previewingCards = new Set<string>();
const drafts = new Map<string, { rev: number; declaration: string; values: PropValues }>();

/** A separate latest-revision Deep Dive iframe gets the on-canvas preview too. */
export function restorePropsPreview(card: Card, frame: HTMLIFrameElement | null) {
  const draft = drafts.get(card.id);
  if (draft?.rev === card.rev) frame?.contentWindow?.postMessage({ type: "desk:props", ...draft }, "*");
}
let nextAnchorReqId = 1;

let currentPalette: Palette = "night";

/** Current vertical scroll offset of a live card iframe in CSS px (0 when unseen). */
export function currentCardScrollTop(cardId: string): number {
  return scrollStates.get(cardId)?.top ?? 0;
}

/** A live card iframe's last reported scroll offset and range in CSS px, or undefined before it reports. */
export const cardScrollState = (cardId: string): { readonly top: number; readonly max: number } | undefined => scrollStates.get(cardId);

/** Asks a live card's sandbox iframe which semantic DOM element sits under card-local `(point.x, point.y)`. */
export function resolveCardAnchor(cardId: string, point: Point, timeoutMs = 400): Promise<ResolvedAnchor | null> {
  const frame = liveFrames.get(cardId);
  const win = frame?.contentWindow;
  if (!win) return Promise.resolve(null);
  const requestId = `anc-${nextAnchorReqId++}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingAnchorResolvers.delete(requestId);
      resolve(null);
    }, timeoutMs);
    pendingAnchorResolvers.set(requestId, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
    win.postMessage({ type: "desk:resolve-anchor", requestId, x: point.x, y: point.y }, "*");
  });
}

/** Answers the `resolveCardAnchor` call waiting on this request, once; unknown or settled ids are ignored. */
function settleAnchorRequest(msg: ResolvedAnchor): void {
  const done = pendingAnchorResolvers.get(msg.requestId);
  if (done) {
    pendingAnchorResolvers.delete(msg.requestId);
    done(msg);
  }
}

/** Registers the DOM section selectors a live card iframe should track on scroll, resize, and reload. */
export function watchCardAnchors(cardId: string, anchors: readonly WatchedAnchor[]): void {
  if (anchors.length === 0) watchedAnchorsByCard.delete(cardId);
  else watchedAnchorsByCard.set(cardId, anchors);
  liveFrames.get(cardId)?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors }, "*");
}

/** Scrolls an overflowing artifact card's iframe vertically by `dy` CSS px, clamping cleanly inside `[0, max]`. */
export function scrollCard(cardId: string, dy: number): void {
  const frame = liveFrames.get(cardId);
  const state = scrollStates.get(cardId);
  if (!frame || !state || state.max <= 0 || dy === 0) return;
  const nextTop = Math.max(0, Math.min(state.max, state.top + dy));
  if (nextTop === state.top) return;
  state.top = nextTop;
  frame.contentWindow?.postMessage({ type: "desk:scroll", dy }, "*");
}

export function postPalette(palette: Palette): void {
  currentPalette = palette;
  for (const frame of liveFrames.values()) frame.contentWindow?.postMessage({ type: "desk:palette", palette }, "*");
}

/** Whether `borrowLiveFrame(cardId, host)` can borrow the card's live iframe synchronously right now. */
export function canBorrowLiveFrame(cardId: string): boolean {
  const frame = liveFrames.get(cardId);
  return Boolean(frame && frame.parentElement && supportsMoveBefore() && !previewingCards.has(cardId));
}

/** Move a card's live iframe into `host` without reloading it. Returns a restore fn, or null when unsupported. */
export function borrowLiveFrame(cardId: string, host: HTMLElement): (() => void) | null {
  const frame = liveFrames.get(cardId);
  const home = frame?.parentElement;
  if (!frame || !home || !supportsMoveBefore() || previewingCards.has(cardId)) return null;
  const pointer = frame.style.pointerEvents;
  moveNodePreserving(host, frame, null);
  frame.style.pointerEvents = "auto";
  return () => {
    frame.style.pointerEvents = pointer;
    if (home.isConnected && frame.isConnected) moveNodePreserving(home, frame, home.firstChild);
  };
}

const livePalette = (): Palette =>
  (typeof document !== "undefined" ? (paletteTarget().dataset.palette as Palette | undefined) : undefined) ?? currentPalette;

function frameSource(card: Card, palette: Palette, previewSha: string | null): { src?: string; srcdoc?: string } {
  return card.srcdoc ? { srcdoc: withPalette(card.srcdoc, palette) } : { src: sandboxUrl(card, palette, previewSha ?? undefined) };
}

/** Strips ephemeral `?rt=` render-token expiry so board refreshes with unchanged content never reload iframes. */
function stableCardUrlKey(url: string | undefined): string {
  if (!url) return "";
  const parsed = URL.parse(url, "http://desk.invalid");
  if (!parsed) return url;
  parsed.searchParams.delete("rt");
  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}

interface FrameHandlers {
  readonly onProps: (declaration: string, spec: CardProps) => void;
  readonly onHeight: (h: number) => void;
  readonly onScrollState: (top: number, max: number) => void;
  readonly onAnchorRects: (scrollTop: number, rects: Readonly<Record<string, AnchorRect | null>>) => void;
  readonly onPicked: (picked: PickedElement, switching: boolean) => void;
  readonly onInspectCancel: () => void;
  /** Escape pressed inside the live document. */
  readonly onEscape: () => void;
  /** `sendPrompt(text)` called by the card's script. */
  readonly onPrompt: (text: string) => void;
}

/** Hands a trusted message from a live card frame to its handler; kinds the card does not own go to `runBridgeMessage`. */
function routeFrameMessage(msg: BridgeMessage, frame: HTMLIFrameElement, handlers: FrameHandlers, switching: boolean): void {
  switch (msg.kind) {
    case "scroll-state":
      return handlers.onScrollState(msg.top, msg.max);
    case "anchor-resolved":
      return settleAnchorRequest(msg);
    case "anchor-rects":
      return handlers.onAnchorRects(msg.scrollTop, msg.rects);
    case "props-ready":
      return handlers.onProps(msg.declaration, msg.spec);
    case "picked":
      return handlers.onPicked(msg, switching);
    case "inspect-cancel":
      return handlers.onInspectCancel();
    case "escape":
      return handlers.onEscape();
    case "prompt":
      return handlers.onPrompt(msg.text);
    default:
      runBridgeMessage(msg, (h) => {
        frame.removeAttribute("data-loading");
        handlers.onHeight(h);
      });
  }
}

function useLiveFrame(card: Card, previewSha: string | null, hydrated: boolean, handlers: FrameHandlers) {
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const liveRev = useRef<number | null>(null);
  const restoreTop = useRef(0);
  const switching = useRef(false);
  const expectedOriginRef = useRef(cardSandboxOrigin(card));
  expectedOriginRef.current = cardSandboxOrigin(card);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!hydrated) return;
    const host = hostRef.current;
    if (!host) return;
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    // Delegated to nested players (web embed cards); the sandbox keeps the card itself opaque-origin.
    frame.setAttribute("allow", "autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.title = card.title;
    frame.className = "artifact-frame";
    // Cold load: the frame stays invisible over the card's palette surface until its document has painted, then
    // fades in, so no palette ever flashes a blank or mismatched canvas. Revision reloads keep the old paint showing.
    frame.dataset.loading = "";
    const reveal = (): void => frame.removeAttribute("data-loading");
    // A palette switch or watched-anchor list posted while the frame was loading is lost; re-send on every load.
    frame.addEventListener("load", () => {
      // Appending the frame loads `about:blank` before the source effect runs; only the card's own document counts.
      if (frameRef.current !== frame) return;
      switching.current = false;
      reveal();
      const top = restoreTop.current;
      restoreTop.current = 0;
      if (top > 0) {
        // A new document starts at zero. The bridge reports the actual offset if the new page is shorter.
        const max = scrollStates.get(card.id)?.max ?? 0;
        handlersRef.current.onScrollState(Math.min(top, max), max);
        frame.contentWindow?.postMessage({ type: "desk:scroll", dy: top }, "*");
      }
      frame.contentWindow?.postMessage({ type: "desk:palette", palette: currentPalette }, "*");
      const watched = watchedAnchorsByCard.get(card.id);
      if (watched && watched.length > 0) frame.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors: watched }, "*");
    });
    host.appendChild(frame);
    frameRef.current = frame;
    liveFrames.set(card.id, frame);
    return () => {
      liveFrames.delete(card.id);
      scrollStates.delete(card.id);
      anchorRectsByCard.delete(card.id);
      watchedAnchorsByCard.delete(card.id);
      previewingCards.delete(card.id);
      frame.remove();
      frameRef.current = null;
      liveRev.current = null;
      restoreTop.current = 0;
    };
  }, [card.id, hydrated]);

  useEffect(() => {
    if (frameRef.current) frameRef.current.title = card.title;
  }, [card.title, hydrated]);

  // Only content revisions (or a revision preview) reload; palette changes are pushed over postMessage instead.
  const latestCardRef = useRef(card);
  latestCardRef.current = card;
  const stableUrlKey = stableCardUrlKey(card.url);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    // A pick queued by the outgoing document cannot be attributed to the incoming revision.
    switching.current = frame.hasAttribute("src") || frame.hasAttribute("srcdoc");
    const previous = liveRev.current;
    liveRev.current = previewSha === null ? card.rev : null;
    // Keep the original offset across overlapping writes, even if a loading document reports zero.
    if (previous !== null && liveRev.current !== null && previous !== card.rev) {
      restoreTop.current ||= currentCardScrollTop(card.id);
    } else {
      restoreTop.current = 0;
      if (switching.current) {
        handlersRef.current.onScrollState(0, scrollStates.get(card.id)?.max ?? 0);
      }
    }
    if (previewSha === null) previewingCards.delete(card.id);
    else previewingCards.add(card.id);
    const source = frameSource(latestCardRef.current, livePalette(), previewSha);
    if (source.srcdoc !== undefined) frame.srcdoc = source.srcdoc;
    else if (source.src) frame.src = source.src;
  }, [card.id, card.rev, stableUrlKey, card.srcdoc, previewSha, hydrated]);

  // Bind after setting src/srcdoc so the handler belongs to the active document's window.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const onMessage = (e: MessageEvent): void => {
      if (!isTrustedBridgeEvent(e, frame, expectedOriginRef.current)) return;
      const msg = parseBridgeMessage(e.data);
      if (msg) routeFrameMessage(msg, frame, handlersRef.current, switching.current);
    };
    const source = frame.contentWindow;
    if (source) {
      if (frameMessages.size === 0) window.addEventListener("message", dispatchFrameMessage);
      frameMessages.set(source, onMessage);
    }
    return () => {
      if (source) frameMessages.delete(source);
      if (frameMessages.size === 0) window.removeEventListener("message", dispatchFrameMessage);
    };
  }, [card.id, card.rev, stableUrlKey, card.srcdoc, previewSha, hydrated]);

  return { hostRef, frameRef };
}

interface ArtifactCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly propsRoom?: number;
  readonly engaged: boolean;
  /** The live iframe takes pointer input and answers clicks with `desk:element-picked`. */
  readonly inspecting: boolean;
  readonly client: DeskClient;
  readonly onExpand: (id: string) => void;
  readonly onInspect: (id: string | null) => void;
  readonly onPicked: (id: string, picked: PickedElement) => void;
  readonly onFork: (id: string) => void;
  /** Escape came from inside the card's iframe, where the board's own key handler never hears it. */
  readonly onEscape: (id: string) => void;
  /** The card's script called `sendPrompt(text)`; untrusted until the human confirms it. */
  readonly onPrompt: (id: string, text: string) => void;
  /** One-line outcome of a share or export action. */
  readonly onNotify: (text: string) => void;
  readonly onApplied: () => void;
  /** The live document's content height (`desk:height`), re-sent whenever the card's frame changes. */
  readonly onContentHeight: (id: string, h: number) => void;
  /** Live scroll position and watched DOM section rects for section-anchored ink. */
  readonly onAnchorLayout?: (id: string, layout: CardAnchorLayout) => void;
  /** Softly dim non-matching cards during `/` search or branch focus. */
  readonly dimmed?: "branch" | "search";
  /** Large boards (20+ cards) defer far-offscreen iframe creation until the card nears the viewport. */
  readonly hydrated?: boolean;
}

export const LOD_ZOOM = 0.3;

/** Bare floating mono label + sandboxed live artifact; hover reveals Live↔PNG, share, and Deep Dive tools. */
export const ArtifactCard = memo(function ArtifactCard({
  card,
  rank,
  selected,
  propsRoom,
  engaged,
  inspecting,
  client,
  onExpand,
  onInspect,
  onPicked,
  onFork,
  onEscape,
  onPrompt,
  onNotify,
  onApplied,
  onContentHeight,
  onAnchorLayout,
  dimmed,
  hydrated = true,
}: ArtifactCardProps): ReactElement {
  const key = heightKey(client.board, card.id);
  const [forcePng, setForcePng] = useState(false);
  const [pngFailed, setPngFailed] = useState(false);
  const [pngLoaded, setPngLoaded] = useState(false);
  const [measuredH, setMeasuredH] = useState<number | undefined>(() => contentHeights.get(key));
  const [atBottom, setAtBottom] = useState(false);
  // Keyed by `rev`, so a new revision arriving mid-preview shows the latest again without an effect.
  const [preview, setPreview] = useState<{ rev: number; revision: Revision } | null>(null);
  const past = preview?.rev === card.rev ? preview.revision : null;
  const previewSha = past?.sha ?? null;
  const [manifest, setManifest] = useState<{ rev: number; declaration: string; spec: CardProps } | null>(null);
  const props = manifest?.rev === card.rev && previewSha === null ? manifest : null;
  const { hostRef, frameRef } = useLiveFrame(card, previewSha, hydrated, {
    onProps: (declaration, spec) => {
      if (previewSha !== null || card.kind !== "html") return;
      setManifest({ rev: card.rev, declaration, spec });
    },
    onHeight: (h) => {
      setMeasuredH(h);
      // Neither revision previews nor local props should resize the shared Frame.
      if (previewSha !== null || drafts.get(card.id)?.rev === card.rev) return;
      contentHeights.set(key, h);
      onContentHeight(card.id, h);
    },
    onScrollState: (top, max) => {
      scrollStates.set(card.id, { top, max });
      setAtBottom(max <= 0 || top >= max - 2);
      if (watchedAnchorsByCard.has(card.id)) {
        onAnchorLayout?.(card.id, { scrollTop: top, rects: anchorRectsByCard.get(card.id) ?? {} });
      }
    },
    onAnchorRects: (scrollTop, rects) => {
      anchorRectsByCard.set(card.id, rects);
      onAnchorLayout?.(card.id, { scrollTop, rects });
    },
    onPicked: (picked, switching) => {
      const rev = past ? past.rev : card.rev;
      if (switching || !rev) return onPicked(card.id, picked);
      const draft = drafts.get(card.id);
      const values = props && draft?.rev === rev ? draft.values : props?.spec.values ?? {};
      const view = { rev, props: values };
      onPicked(card.id, { ...picked, element: { ...picked.element, view } });
    },
    onInspectCancel: () => onInspect(null),
    onEscape: () => onEscape(card.id),
    onPrompt: (text) => onPrompt(card.id, text),
  });
  const previewProps = useCallback((values: PropValues) => {
    if (!props) return;
    const { rev, declaration, spec } = props;
    if (spec.controls.some(c => values[c.key] !== spec.values[c.key])) drafts.set(card.id, { rev, declaration, values });
    else drafts.delete(card.id);
    frameRef.current?.contentWindow?.postMessage({ type: "desk:props", declaration, values }, "*");
  }, [card.id, frameRef, props]);
  const panelHost = propsRoom !== undefined && props ? hostRef.current?.closest(".app") : null;
  const hasPng = !card.srcdoc && !pngFailed;
  // Keep the live renderer active at every zoom level; PNG mode is explicit opt-in and waits until loaded.
  const showPng = hasPng && !inspecting && forcePng && previewSha === null;
  const hideLive = showPng && pngLoaded;
  const canInspect = card.kind === "html";
  const { x, y, w, h } = card.frame;

  useEffect(() => {
    setPngLoaded(false);
  }, [card.rev, forcePng]);

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: "desk:inspect", enabled: inspecting }, "*");
  }, [frameRef, inspecting]);

  // Keep the card's scrollable range in sync whenever its frame height or measured content height changes.
  useEffect(() => {
    const max = measuredH === undefined ? 0 : Math.max(0, Math.ceil(measuredH - h));
    const prev = scrollStates.get(card.id);
    const top = prev ? Math.min(prev.top, max) : 0;
    scrollStates.set(card.id, { top, max });
    setAtBottom(max <= 0 || top >= max - 2);
  }, [card.id, h, measuredH]);

  // The bridge only reports height changes, so a frame that moved for another reason (a server merge, a
  // resize gesture ending, a switch back to `auto`) re-checks against the last measured height.
  useEffect(() => {
    const last = contentHeights.get(key);
    if (last !== undefined) onContentHeight(card.id, last);
  }, [card.id, card.frame.w, card.frame.h, card.frame.heightMode, key, onContentHeight]);

  const overflow = isOverflowing(h, measuredH) && !showPng;

  return (
    <div
      className="card"
      data-card-id={card.id}
      data-selected={selected || undefined}
      data-engaged={engaged || undefined}
      data-inspecting={inspecting || undefined}
      data-overflow={overflow || undefined}
      data-dim={dimmed}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: w, height: h, zIndex: rank }}
    >
      {panelHost && props && propsRoom !== undefined && !showPng && createPortal(
        <CardPropsPanel key={card.rev} room={propsRoom} card={card} spec={props.spec} client={client} preview={previewProps} onApplied={onApplied} onNotify={onNotify} />,
        panelHost,
      )}
      <div className="card-chrome">
        <span className="card-ident">
          <span className="card-label">
            <span className="card-title">{card.title}</span>
            {card.rev <= 1 && <span className="card-rev">v{card.rev}</span>}
          </span>
          {card.rev > 1 && (
            <RevisionMenu card={card} client={client} previewSha={previewSha} onPreview={(revision) => setPreview(revision && { rev: card.rev, revision })} />
          )}
        </span>
        <span className="card-tools">
          {hasPng && (
            <IconButton
              icon={showPng ? "live" : "image"}
              label={showPng ? "Show live artifact" : "Show 2× snapshot"}
              onClick={() => setForcePng((v) => !v)}
            />
          )}
          {canInspect && (
            <IconButton
              icon="inspect"
              label={inspecting ? "Stop inspecting" : "Inspect element"}
              active={inspecting}
              onClick={() => onInspect(inspecting ? null : card.id)}
            />
          )}
          <ShareMenu card={card} client={client} getShareUrl={() => sandboxUrl(card, livePalette(), previewSha ?? undefined)} png={hasPng} onNotify={onNotify} />
          <IconButton icon="fork" label="Fork variant" onClick={() => onFork(card.id)} />
          <IconButton icon="expand" label="Deep dive" onClick={() => onExpand(card.id)} />
        </span>
      </div>
      <div className="card-body">
        <div ref={hostRef} className="card-live" style={{ visibility: hideLive ? "hidden" : "visible" }} />
        {showPng && (
          <img
            className="card-png"
            src={cardPngUrl(card)}
            alt={`${card.title} snapshot`}
            draggable={false}
            onLoad={() => setPngLoaded(true)}
            onError={() => setPngFailed(true)}
          />
        )}
        {overflow && !atBottom && <div className="card-overflow-fade" aria-hidden="true" />}
      </div>
    </div>
  );
});
