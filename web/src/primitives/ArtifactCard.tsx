import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { moveNodePreserving, parseBridgeMessage, runBridgeMessage, supportsMoveBefore, type PickedElement } from "../engine/bridge";
import { cardPngUrl, sandboxUrl } from "../engine/boardSync";
import { withPalette } from "../engine/fallbackBoard";
import { isOverflowing } from "../engine/sizing";
import type { Card, Palette } from "../types";
import { IconButton } from "../components/icons";

/**
 * Live iframes are created imperatively (React never re-parents them), so zooming, restacking and
 * LOD toggles never reload an artifact. Pointer events stay off (CSS) unless the card is engaged,
 * so drags and pen strokes are never swallowed by an iframe. The Deep Dive borrows the same element via Node.moveBefore.
 */
const liveFrames = new Map<string, HTMLIFrameElement>();
export const contentHeights = new Map<string, number>();
const scrollStates = new Map<string, { top: number; max: number }>();

let currentPalette: Palette = "night";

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

/** Move a card's live iframe into `host` without reloading it. Returns a restore fn, or null when unsupported. */
export function borrowLiveFrame(cardId: string, host: HTMLElement): (() => void) | null {
  const frame = liveFrames.get(cardId);
  const home = frame?.parentElement;
  if (!frame || !home || !supportsMoveBefore()) return null;
  const pointer = frame.style.pointerEvents;
  moveNodePreserving(host, frame, null);
  frame.style.pointerEvents = "auto";
  return () => {
    frame.style.pointerEvents = pointer;
    if (home.isConnected && frame.isConnected) moveNodePreserving(home, frame, home.firstChild);
  };
}

function frameSource(card: Card, palette: Palette): { src?: string; srcdoc?: string } {
  return card.srcdoc ? { srcdoc: withPalette(card.srcdoc, palette) } : { src: sandboxUrl(card, palette) };
}

interface FrameHandlers {
  readonly onHeight: (h: number) => void;
  readonly onScrollState: (top: number, max: number) => void;
  readonly onPicked: (picked: PickedElement) => void;
  readonly onInspectCancel: () => void;
  /** Escape pressed inside the live document. */
  readonly onEscape: () => void;
}

function useLiveFrame(card: Card, handlers: FrameHandlers) {
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    // Delegated to nested players (web embed cards); the sandbox keeps the card itself opaque-origin.
    frame.setAttribute("allow", "autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.title = card.title;
    frame.className = "artifact-frame";
    // A palette switch posted while the frame was still loading is lost; re-send the current one on every load.
    frame.addEventListener("load", () => frame.contentWindow?.postMessage({ type: "desk:palette", palette: currentPalette }, "*"));
    host.appendChild(frame);
    frameRef.current = frame;
    liveFrames.set(card.id, frame);
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== frame.contentWindow) return;
      const msg = parseBridgeMessage(e.data);
      if (msg?.kind === "scroll-state") handlersRef.current.onScrollState(msg.top, msg.max);
      else if (msg?.kind === "picked") handlersRef.current.onPicked(msg);
      else if (msg?.kind === "inspect-cancel") handlersRef.current.onInspectCancel();
      else if (msg?.kind === "escape") handlersRef.current.onEscape();
      else if (msg) runBridgeMessage(msg, (h) => handlersRef.current.onHeight(h));
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      liveFrames.delete(card.id);
      scrollStates.delete(card.id);
      frame.remove();
      frameRef.current = null;
    };
  }, [card.id]);

  useEffect(() => {
    if (frameRef.current) frameRef.current.title = card.title;
  }, [card.title]);

  // Only content revisions reload; palette changes are pushed over postMessage instead.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const domPalette = (typeof document !== "undefined" ? (document.documentElement.dataset.palette as Palette | undefined) : undefined) ?? currentPalette;
    const source = frameSource(card, domPalette);
    if (source.srcdoc !== undefined) frame.srcdoc = source.srcdoc;
    else if (source.src) frame.src = source.src;
  }, [card.id, card.rev, card.url, card.srcdoc]);

  return { hostRef, frameRef };
}

interface ArtifactCardProps {
  readonly card: Card;
  readonly rank: number;
  readonly selected: boolean;
  readonly engaged: boolean;
  /** The live iframe takes pointer input and answers clicks with `desk:element-picked`. */
  readonly inspecting: boolean;
  readonly onExpand: (id: string) => void;
  readonly onInspect: (id: string | null) => void;
  readonly onPicked: (id: string, picked: PickedElement) => void;
  readonly onFork: (id: string) => void;
  /** Escape came from inside the card's iframe, where the board's own key handler never hears it. */
  readonly onEscape: (id: string) => void;
  /** The live document's content height (`desk:height`), re-sent whenever the card's frame changes. */
  readonly onContentHeight: (id: string, h: number) => void;
  /** Softly dim non-matching cards during `/` search or branch focus. */
  readonly dimmed?: "branch" | "search";
}

export const LOD_ZOOM = 0.3;

/** Bare floating mono label + sandboxed live artifact; hover reveals Live↔PNG and Deep Dive toggles. */
export const ArtifactCard = memo(function ArtifactCard({
  card,
  rank,
  selected,
  engaged,
  inspecting,
  onExpand,
  onInspect,
  onPicked,
  onFork,
  onEscape,
  onContentHeight,
  dimmed,
}: ArtifactCardProps): ReactElement {
  const [forcePng, setForcePng] = useState(false);
  const [pngFailed, setPngFailed] = useState(false);
  const [pngLoaded, setPngLoaded] = useState(false);
  const [measuredH, setMeasuredH] = useState<number | undefined>(() => contentHeights.get(card.id));
  const [atBottom, setAtBottom] = useState(false);
  const { hostRef, frameRef } = useLiveFrame(card, {
    onHeight: (h) => {
      contentHeights.set(card.id, h);
      setMeasuredH(h);
      onContentHeight(card.id, h);
    },
    onScrollState: (top, max) => {
      scrollStates.set(card.id, { top, max });
      setAtBottom(max <= 0 || top >= max - 2);
    },
    onPicked: (picked) => onPicked(card.id, picked),
    onInspectCancel: () => onInspect(null),
    onEscape: () => onEscape(card.id),
  });
  const hasPng = !card.srcdoc && !pngFailed;
  // Keep the live renderer active at every zoom level; PNG mode is explicit opt-in and waits until loaded.
  const showPng = hasPng && !inspecting && forcePng;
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
    const last = contentHeights.get(card.id);
    if (last !== undefined) onContentHeight(card.id, last);
  }, [card.id, card.frame.w, card.frame.h, card.frame.heightMode, onContentHeight]);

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
      <div className="card-chrome">
        <span className="card-label">
          <span className="card-title">{card.title}</span>
          <span className="card-rev">v{card.rev}</span>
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
