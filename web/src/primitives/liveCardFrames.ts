import type { PropValues } from "../../../src/domain/card-props";
import { isSafari } from "../engine/device";
import { paletteTarget } from "../host";
import { moveNodePreserving, supportsMoveBefore } from "../engine/moveNode";
import type { ResolvedAnchor } from "../engine/bridge";
import { propView, type PropView } from "../engine/propView";
import type { AnchorRect } from "../engine/elementCaps";
import type { WatchedAnchor } from "../engine/sectionAnchor";
import type { Card, Mark } from "../types";
import type { Palette } from "../../../src/domain/board-values";
import type { Point } from "../../../src/domain/geo";

// why: an iframe reloads when it is re-parented, so React never owns these and only `moveBefore` may move them.
export const liveFrames = new Map<string, HTMLIFrameElement>();

// why: a page can't hear a scroll until its bridge answers, so until then only the wanted position moves.
export const openingFrames = new WeakSet<HTMLIFrameElement>();

export const contentHeights = new Map<string, number>();
export const heightKey = (boardId: string, cardId: string): string => `${boardId}/${cardId}`;
export const scrollStates = new Map<string, { top: number; max: number }>();
export const anchorRectsByCard = new Map<string, Readonly<Record<string, AnchorRect | null>>>();
export const watchedAnchorsByCard = new Map<string, readonly WatchedAnchor[]>();
const pendingAnchorResolvers = new Map<string, (res: ResolvedAnchor | null) => void>();
export const previewingCards = new Set<string>();
export const propsDrafts = new Map<string, { rev: number; declaration: string; values: PropValues; component?: PropView["component"] }>();
export const shownInstances = new Map<string, PropView>();

export function noteView({ cardId, element }: Pick<Mark, "cardId" | "element">): PropView | undefined {
  if (cardId === null || element) return undefined;
  const draft = propsDrafts.get(cardId);
  return draft ? propView(draft.rev, draft.values, draft.component) : shownInstances.get(cardId);
}

export function restorePropsPreview(card: Card, frame: HTMLIFrameElement | null) {
  const draft = propsDrafts.get(card.id);
  if (draft?.rev !== card.rev) return;
  const { declaration, values } = draft;
  frame?.contentWindow?.postMessage({ type: "desk:props", declaration, values }, "*");
}
let nextAnchorReqId = 1;

export let currentPalette: Palette = "night";

export function currentCardScrollTop(cardId: string): number {
  return scrollStates.get(cardId)?.top ?? 0;
}

export const cardScrollState = (cardId: string): { readonly top: number; readonly max: number } | undefined => scrollStates.get(cardId);

export const maxCardScroll = (cardId: string): number => scrollStates.get(cardId)?.max ?? 0;

export function resolveCardAnchor(cardId: string, at: Point | { readonly selector: string }, timeoutMs = 400): Promise<ResolvedAnchor | null> {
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
    win.postMessage({ type: "desk:resolve-anchor", requestId, ...at }, "*");
  });
}

export function settleAnchorRequest(msg: ResolvedAnchor): void {
  const done = pendingAnchorResolvers.get(msg.requestId);
  if (done) {
    pendingAnchorResolvers.delete(msg.requestId);
    done(msg);
  }
}

export function watchCardAnchors(cardId: string, anchors: readonly WatchedAnchor[]): void {
  if (anchors.length === 0) watchedAnchorsByCard.delete(cardId);
  else watchedAnchorsByCard.set(cardId, anchors);
  liveFrames.get(cardId)?.contentWindow?.postMessage({ type: "desk:watch-anchors", anchors }, "*");
}

export function scrollCard(cardId: string, dy: number): void {
  const frame = liveFrames.get(cardId);
  const state = scrollStates.get(cardId);
  if (!frame || !state || state.max <= 0 || dy === 0) return;
  const nextTop = Math.max(0, Math.min(state.max, state.top + dy));
  if (nextTop === state.top) return;
  state.top = nextTop;
  if (!openingFrames.has(frame)) frame.contentWindow?.postMessage({ type: "desk:scroll", dy }, "*");
}

export function postPalette(palette: Palette): void {
  currentPalette = palette;
  for (const frame of liveFrames.values()) frame.contentWindow?.postMessage({ type: "desk:palette", palette }, "*");
}

export function markCardPreviewing(cardId: string, previewing: boolean): void {
  if (previewing) previewingCards.add(cardId);
  else previewingCards.delete(cardId);
}

const frameMessages = new Map<MessageEventSource, (event: MessageEvent) => void>();
function dispatchFrameMessage(event: MessageEvent) {
  if (event.source) frameMessages.get(event.source)?.(event);
}

export function hearFrame({ contentWindow: source }: HTMLIFrameElement, onMessage: (event: MessageEvent) => void): (() => void) | undefined {
  if (!source) return undefined;
  if (frameMessages.size === 0) window.addEventListener("message", dispatchFrameMessage);
  frameMessages.set(source, onMessage);
  return () => {
    frameMessages.delete(source);
    if (frameMessages.size === 0) window.removeEventListener("message", dispatchFrameMessage);
  };
}

export function holdStill(frame: HTMLIFrameElement, on: boolean): void {
  frame.contentWindow?.postMessage({ type: "desk:still", on }, "*");
}

export function setInspecting(frame: HTMLIFrameElement | null, { inspecting, inspected }: { readonly inspecting: boolean; readonly inspected: boolean | undefined }): void {
  frame?.contentWindow?.postMessage({ type: "desk:inspect", enabled: inspecting, keep: inspected }, "*");
}

export function giveInputToBoard(frame: HTMLIFrameElement, on: boolean): void {
  frame.contentWindow?.postMessage({ type: "desk:board-input", on }, "*");
}

export function canBorrowLiveFrame(cardId: string): boolean {
  const frame = liveFrames.get(cardId);
  return Boolean(frame && frame.parentElement && supportsMoveBefore() && !previewingCards.has(cardId));
}

export function borrowLiveFrame(cardId: string, host: HTMLElement): (() => void) | null {
  const frame = liveFrames.get(cardId);
  const home = frame?.parentElement;
  if (!frame || !home || !supportsMoveBefore() || previewingCards.has(cardId)) return null;
  const pointer = frame.style.pointerEvents;
  moveNodePreserving(host, frame, null);
  frame.style.pointerEvents = "auto";
  giveInputToBoard(frame, false);
  if (isSafari()) holdStill(frame, false);
  return () => {
    frame.style.pointerEvents = pointer;
    giveInputToBoard(frame, true);
    if (isSafari()) holdStill(frame, true);
    if (home.isConnected && frame.isConnected) moveNodePreserving(home, frame, home.firstChild);
  };
}

export const livePalette = (): Palette =>
  (typeof document !== "undefined" ? (paletteTarget().dataset.palette as Palette | undefined) : undefined) ?? currentPalette;
