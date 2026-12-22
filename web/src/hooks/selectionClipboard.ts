import { cardRawUrl } from "../engine/server-sync/deskClient";
import { DEFAULT_BOARD_SLUG } from "../../../src/domain/identifiers";
import { apiBase } from "../host";
import { itemsInFrame } from "../engine/interaction";
import { translateShape } from "../engine/rigging";
import { selectionBounds } from "../engine/riggingGeometry";
import { frameDescendants, editableInk } from "../engine/structure";
import type { ArrowBinding, Board, Card, Frame, InkShape } from "../types";
import { newId, newSeed, visibleInk } from "./canvasHelpers";
import type { SelectionController } from "./useSelectionState";

async function readContent(card: Card, boardId: string) {
  try {
    const response = await fetch(cardRawUrl(card, boardId));
    const detail = response.ok ? await response.json() : null;
    if (typeof detail?.content !== "string" || detail.truncated) return null;
    const { content, kits, meta } = detail;
    return { content, kits, meta };
  } catch {
    return null;
  }
}

export function captureSelection(
  board: Board,
  { selection, inkSelection, selectedFrame }: SelectionController["selectionRef"]["current"],
  online: boolean,
  boardId = DEFAULT_BOARD_SLUG,
) {
  const frameIds = selectedFrame ? frameDescendants(board.frames, selectedFrame) : new Set<string>();
  const frames = board.frames.filter((frame) => frameIds.has(frame.id));
  const frame = frames.find((f) => f.id === selectedFrame);
  const contents = frame && itemsInFrame(board, frame, frameIds);
  const cardIds = contents ? new Set(contents.cards) : selection;
  const cards = board.cards.filter((card) => cardIds.has(card.id) && !card.x?.pending);
  const ids = contents ? new Set(contents.ink) : editableInk(board, inkSelection);
  const ink = visibleInk(board).filter((s) => ids.has(s.id));
  const bounds = frame ?? selectionBounds(cards, ink);
  if (!bounds) return null;
  return {
    token: crypto.getRandomValues(new Uint32Array(4)).join("-"),
    boardId,
    base: apiBase(),
    cards, frames, ink, bounds, selectedFrame,
    contents: online ? Promise.all(cards.map((card) => readContent(card, boardId))) : null,
  };
}

type CopiedSelection = NonNullable<ReturnType<typeof captureSelection>>;

// Desk remounts the editor on board switches. Keep only the last copy in memory.
// Other tabs on this host must have the opaque clipboard token to request it.
let latest: CopiedSelection | null = null;
let sender: BroadcastChannel | undefined;
const channelName = (token: string) => `draugh:copy:${apiBase()}:${token}`;

export function rememberSelection(source: CopiedSelection): void {
  sender?.close();
  latest = source;
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(channelName(source.token));
  sender = channel;
  channel.onmessage = async ({ data }) => {
    if (data !== "paste" || source.base !== apiBase()) return;
    const contents = await source.contents;
    if (sender === channel) channel.postMessage({ ...source, contents });
  };
}

export function findSelection(token: string): Promise<CopiedSelection | null> | null {
  if (latest?.token === token && latest.base === apiBase()) return Promise.resolve(latest);
  if (!/^\d{1,10}(-\d{1,10}){3}$/.test(token) || typeof BroadcastChannel === "undefined") return null;
  return new Promise((resolve) => {
    const channel = new BroadcastChannel(channelName(token));
    const finish = (source: CopiedSelection | null) => {
      clearTimeout(timer);
      channel.close();
      resolve(source);
    };
    const timer = setTimeout(() => finish(null), 3000);
    channel.onmessage = ({ data }) => {
      if (data?.token === token && data.base === apiBase()) finish({ ...data, contents: Promise.resolve(data.contents) });
    };
    channel.postMessage("paste");
  });
}

export function makeCopies(source: CopiedSelection, view: Frame, count = 1, boardId = source.boardId) {
  const { bounds, cards, frames, ink } = source;
  const offset = 16 * count;
  const x = bounds.x + bounds.w / 2;
  const y = bounds.y + bounds.h / 2;
  const visible = boardId === source.boardId && x >= view.x && x <= view.x + view.w && y >= view.y && y <= view.y + view.h;
  const dx = visible
    ? offset + (source.selectedFrame ? bounds.w * count : 0)
    : view.x + view.w / 2 - x + offset - 16;
  const dy = visible ? (source.selectedFrame ? 0 : offset) : view.y + view.h / 2 - y + offset - 16;
  const move = <T extends Frame>(f: T) => ({ ...f, x: f.x + dx, y: f.y + dy });
  const ids = {
    card: new Map(cards.map((c) => [c.id, newId("card")])),
    frame: new Map(frames.map((f) => [f.id, newId("frame")])),
    shape: new Map(ink.map((s) => [s.id, newId("ink")])),
  };
  const groups = new Map<string, string>();
  const membership = (s: { groupId?: string; parentId?: string }) => {
    const groupId = s.groupId ? groups.get(s.groupId) ?? newId("group") : undefined;
    if (s.groupId && groupId) groups.set(s.groupId, groupId);
    return { groupId, parentId: s.parentId && ids.frame.get(s.parentId) };
  };
  const bind = (binding?: ArrowBinding) => {
    const targetId = binding && ids[binding.targetKind].get(binding.targetId);
    return binding && targetId ? { ...binding, targetId } : undefined;
  };
  return {
    cards: cards.map((c) => ({ ...c, id: ids.card.get(c.id)!, frame: move(c.frame) })),
    frames: frames.map((f) => ({ ...move(f), ...membership(f), id: ids.frame.get(f.id)! })),
    selectedFrame: source.selectedFrame ? ids.frame.get(source.selectedFrame) ?? null : null,
    ink: ink.map((s): InkShape => {
      const cardId = s.cardId && ids.card.get(s.cardId);
      return {
        ...translateShape(s, dx, dy), ...membership(s),
        id: ids.shape.get(s.id)!, seed: newSeed(), markId: undefined,
        cardId, sectionAnchor: cardId ? s.sectionAnchor : undefined,
        ...("x1" in s ? { startBinding: bind(s.startBinding), endBinding: bind(s.endBinding) } : {}),
      };
    }),
  };
}
