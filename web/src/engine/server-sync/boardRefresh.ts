import { sameCanvasFrame, sameInkShape, samePrimitive } from "./inkEquality";
import { sameCard, sameEdge, sameFrame } from "./cardEquality";
import { edgeWire } from "./edgeDecode";
import type { Board, Card, Edge } from "../../types";
import { mergeServerBoard, mergeServerCards, mergeMarks } from "./boardMerge";
import { reuseBoard, reuseById } from "./boardReuse";
import type { Canvas } from "./canvasChanges";

function remoteItems<T extends { readonly id: string }>(base: readonly T[], incoming: readonly T[], equal: (a: T, b: T) => boolean) {
  const before = new Map(base.map(item => [item.id, item]));
  const writes = new Map(incoming.filter(item => {
    const old = before.get(item.id);
    return !old || !equal(old, item);
  }).map(item => [item.id, item]));
  const removed = new Set(before.keys());
  for (const item of incoming) removed.delete(item.id);
  return (items: readonly T[]): readonly T[] => {
    if (!writes.size && !removed.size) return items;
    const pending = new Map(writes);
    const kept = items.flatMap((item) => {
      if (removed.has(item.id)) return [];
      const replacement = pending.get(item.id) ?? item;
      pending.delete(item.id);
      return [replacement];
    });
    const next = [...kept, ...pending.values()];
    return next.length === items.length && next.every((item, i) => item === items[i]) ? items : next;
  };
}

function keepEchoedFrames(merged: readonly Card[], before: readonly Card[], echoed: ReadonlySet<string>): readonly Card[] {
  if (echoed.size === 0 || merged === before) return merged;
  const frames = new Map(before.map(c => [c.id, c.frame]));
  let restored = false;
  const adjusted = merged.map(c => {
    const frame = frames.get(c.id);
    if (!frame || !echoed.has(c.id) || frame === c.frame) return c;
    restored = true;
    return { ...c, frame };
  });
  if (!restored) return merged;
  return adjusted.length === before.length && adjusted.every((c, i) => sameCard(c, before[i]!)) ? before : adjusted;
}

function refreshEdges(edges: readonly Edge[], live: ReadonlySet<string>, changed: ReadonlyMap<string, Edge[]>): readonly Edge[] {
  const stale = (e: Edge) => !live.has(e.from) || !live.has(e.to) || changed.has(e.to);
  const added = [...changed.values()].flat();
  if (added.length === 0 && !edges.some(stale)) return edges;
  return [...edges.filter(e => !stale(e)), ...added];
}

export function boardRefresh(present: Board, synced: Canvas, server: Board, keepCanvas: boolean, dragging: ReadonlySet<string>, pendingNotes: ReadonlySet<string>) {
  const ink = keepCanvas ? undefined : remoteItems(synced.ink, server.ink, sameInkShape);
  const frames = keepCanvas ? undefined : remoteItems(synced.frames, server.frames, sameCanvasFrame);
  const changedEdges = changedIncomingEdges(present, server);
  const live = new Set(server.cards.map(c => c.id));
  const at = new Map(present.cards.map(c => [c.id, c.frame]));
  const echoed = new Set(server.cards.filter(c => {
    const frame = at.get(c.id);
    return frame && sameFrame(frame, c.frame);
  }).map(c => c.id));
  return (snapshot: Board): Board => {
    if (snapshot === present) return mergeServerBoard(snapshot, server, dragging, keepCanvas ? "local" : "server", pendingNotes);
    return reuseBoard(snapshot, {
      cards: keepEchoedFrames(mergeServerCards(snapshot.cards, server.cards, dragging), snapshot.cards, echoed),
      frames: frames?.(snapshot.frames) ?? snapshot.frames,
      edges: refreshEdges(snapshot.edges, live, changedEdges),
      marks: mergeMarks(snapshot.marks, server.marks, pendingNotes),
      ink: ink?.(snapshot.ink) ?? snapshot.ink,
      primitives: reuseById(snapshot.primitives ?? [], server.primitives ?? [], samePrimitive),
      seq: Math.max(snapshot.seq, server.seq),
    });
  };
}

function inboundEdges(edges: readonly Edge[]): Map<string, Edge[]> {
  const groups = new Map<string, Edge[]>();
  for (const edge of edges) {
    const group = groups.get(edge.to);
    if (group) group.push(edge);
    else groups.set(edge.to, [edge]);
  }
  return groups;
}

export function changedIncomingEdges(previous: Board, next: Board): Map<string, Edge[]> {
  const changed = new Map<string, Edge[]>();
  if (previous.edges === next.edges) return changed;
  const live = new Set(next.cards.map((card) => card.id));
  const before = inboundEdges(previous.edges);
  const after = inboundEdges(next.edges);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (!live.has(id)) continue;
    const left = before.get(id) ?? [];
    const right = after.get(id) ?? [];
    const unchanged = left.length === right.length && left.every((edge, i) => {
      const other = right[i]!;
      return sameEdge(edge, other) || JSON.stringify(edgeWire(edge)) === JSON.stringify(edgeWire(other));
    });
    if (!unchanged) changed.set(id, right);
  }
  return changed;
}
