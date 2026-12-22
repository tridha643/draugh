import { useEffect, useRef } from "react";
import { isTrustedBridgeEvent } from "../engine/frameTrust";
import { parseBridgeMessage, runBridgeMessage, type BridgeMessage, type PageProps, type PickedElement } from "../engine/bridge";
import type { AnchorRect } from "../engine/elementCaps";
import { cardSandboxOrigin, sandboxUrl } from "../engine/server-sync/cardUrls";
import { withPalette } from "../engine/srcdocPalette";
import type { Card } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import {
  settleAnchorRequest,
  maxCardScroll,
  currentPalette,
  watchedAnchorsByCard,
  liveFrames,
  scrollStates,
  anchorRectsByCard,
  previewingCards,
  currentCardScrollTop,
  markCardPreviewing,
  livePalette,
  holdStill,
} from "./liveCardFrames";

const ANSWER_MS = 1_500;
const frameMessages = new Map<MessageEventSource, (event: MessageEvent) => void>();
function dispatchFrameMessage(event: MessageEvent) {
  if (event.source) frameMessages.get(event.source)?.(event);
}

function frameSource(card: Card, palette: Palette, previewSha: string | null): { src?: string; srcdoc?: string } {
  return card.srcdoc ? { srcdoc: withPalette(card.srcdoc, palette) } : { src: sandboxUrl(card, palette, previewSha ?? undefined) };
}

function loadFrameSource(frame: HTMLIFrameElement, source: ReturnType<typeof frameSource>): void {
  if (source.srcdoc !== undefined) frame.srcdoc = source.srcdoc;
  else if (source.src) frame.src = source.src;
}

function stableCardUrlKey(url: string | undefined): string {
  if (!url) return "";
  const parsed = URL.parse(url, "http://desk.invalid");
  if (!parsed) return url;
  parsed.searchParams.delete("rt");
  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}

interface FrameHandlers {
  readonly onLoaded: () => void;
  readonly onUnloaded: () => void;
  readonly onUnanswered: () => void;
  readonly onLayers: (needed: boolean) => void;
  readonly onProps: (props: PageProps) => void;
  readonly onHeight: (h: number) => void;
  readonly onScrollState: (top: number, max: number) => void;
  readonly onAnchorRects: (scrollTop: number, rects: Readonly<Record<string, AnchorRect | null>>) => void;
  readonly onPicked: (picked: PickedElement, switching: boolean) => void;
  readonly onInspectCancel: () => void;
  readonly onEscape: () => void;
  readonly onPrompt: (text: string) => void;
}

function routeFrameMessage(msg: BridgeMessage, frame: HTMLIFrameElement, handlers: FrameHandlers, switching: boolean): void {
  switch (msg.kind) {
    case "scroll-state":
      return handlers.onScrollState(msg.top, msg.max);
    case "anchor-resolved":
      return settleAnchorRequest(msg);
    case "anchor-rects":
      return handlers.onAnchorRects(msg.scrollTop, msg.rects);
    case "props-ready":
      return handlers.onProps(msg);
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

interface FrameUse {
  readonly live: boolean;
  readonly inspecting: boolean;
  readonly still: boolean | undefined;
  readonly mainRev: number | undefined;
}

export function useLiveFrame(card: Card, previewSha: string | null, use: FrameUse, handlers: FrameHandlers) {
  const { live, inspecting, still, mainRev } = use;
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const liveVersion = useRef<string | null>(null);
  const restoreTop = useRef(0);
  const switching = useRef(false);
  const expectedOriginRef = useRef(cardSandboxOrigin(card));
  expectedOriginRef.current = cardSandboxOrigin(card);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const latestUse = useRef(use);
  latestUse.current = use;
  const latestCardRef = useRef(card);
  latestCardRef.current = card;
  const answered = useRef(false);
  const askedForUrl = useRef(false);

  useEffect(() => {
    if (!live) return;
    const host = hostRef.current;
    if (!host) return;
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("allow", "autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.title = card.title;
    frame.className = "artifact-frame";
    frame.dataset.loading = "";
    answered.current = false;
    askedForUrl.current = false;
    let answerTimer: ReturnType<typeof setTimeout> | undefined;
    const reveal = (): void => frame.removeAttribute("data-loading");
    frame.addEventListener("load", () => {
      const isAboutBlankLoad = frameRef.current !== frame;
      if (isAboutBlankLoad) return;
      switching.current = false;
      reveal();
      clearTimeout(answerTimer);
      // why: the address of a private Card stops working after ten minutes, and the error page never answers.
      answerTimer = setTimeout(() => {
        if (answered.current || askedForUrl.current) return;
        askedForUrl.current = true;
        handlersRef.current.onUnanswered();
      }, ANSWER_MS);
      const top = restoreTop.current;
      restoreTop.current = 0;
      if (top > 0) {
        const max = maxCardScroll(card.id);
        handlersRef.current.onScrollState(Math.min(top, max), max);
        frame.contentWindow?.postMessage({ type: "desk:scroll", dy: top }, "*");
      }
      frame.contentWindow?.postMessage({ type: "desk:palette", palette: currentPalette }, "*");
      const { inspecting: inspect, still: hold } = latestUse.current;
      if (inspect) frame.contentWindow?.postMessage({ type: "desk:inspect", enabled: true }, "*");
      if (hold !== undefined) holdStill(frame, hold);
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
      clearTimeout(answerTimer);
      handlersRef.current.onUnloaded();
      previewingCards.delete(card.id);
      frame.remove();
      frameRef.current = null;
      liveVersion.current = null;
      restoreTop.current = 0;
    };
  }, [card.id, live]);

  useEffect(() => {
    if (frameRef.current) frameRef.current.title = card.title;
  }, [card.title, live]);

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: "desk:inspect", enabled: inspecting }, "*");
  }, [inspecting]);

  useEffect(() => {
    if (frameRef.current && still !== undefined) holdStill(frameRef.current, still);
  }, [still]);

  useEffect(() => {
    if (!frameRef.current || !askedForUrl.current || answered.current) return;
    loadFrameSource(frameRef.current, frameSource(latestCardRef.current, livePalette(), previewSha));
  }, [card.url, previewSha]);

  const stableUrlKey = stableCardUrlKey(card.url);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    switching.current = frame.hasAttribute("src") || frame.hasAttribute("srcdoc");
    const previous = liveVersion.current;
    liveVersion.current = previewSha === null ? `${card.rev}/${mainRev}` : null;
    if (previous !== null && liveVersion.current !== null && previous !== liveVersion.current) {
      restoreTop.current ||= currentCardScrollTop(card.id);
    } else {
      restoreTop.current = 0;
      if (switching.current) {
        handlersRef.current.onScrollState(0, maxCardScroll(card.id));
      }
    }
    markCardPreviewing(card.id, previewSha !== null);
    loadFrameSource(frame, frameSource(latestCardRef.current, livePalette(), previewSha));
  }, [card.id, card.rev, mainRev, stableUrlKey, card.srcdoc, previewSha, live]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const onMessage = (e: MessageEvent): void => {
      if (!isTrustedBridgeEvent(e, frame, expectedOriginRef.current)) return;
      const msg = parseBridgeMessage(e.data);
      if (!msg) return;
      if (!answered.current) handlersRef.current.onLoaded();
      answered.current = true;
      if (msg.kind === "layers") handlersRef.current.onLayers(msg.needed);
      else routeFrameMessage(msg, frame, handlersRef.current, switching.current);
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
  }, [card.id, card.rev, stableUrlKey, card.srcdoc, previewSha, live]);

  return { hostRef, frameRef };
}
