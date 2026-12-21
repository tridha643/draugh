import { describe, expect, it } from "vitest";
import type { Board, Card, InkShape, Mark } from "../types";
import {
  applyEvent,
  boardRefresh,
  EMPTY_REMOTE_REBASE,
  mergeServerBoard,
  reconcileBoard,
  recordRemoteBoardDiff,
  recordRemoteRefresh,
  type DeskEvent,
} from "./boardSync";
import {
  commit,
  commitVersioned,
  createHistory,
  createVersionedHistory,
  moveCards,
  rebase,
  redo,
  replacePresent,
  stepVersioned,
  undo,
  type History,
} from "./interaction";
import { adoptServerMark, detachOrphanNotes, noteKey, resolveNotes } from "./notes";
import { resolveBindings, resolveBindingsFrom } from "./snap";

// ── A tiny seeded property runner (mirrors the server's test/prop.ts) ───────

interface Rng {
  readonly int: (lo: number, hi: number) => number;
}

/** mulberry32: identical sequences for identical seeds. */
const makeRng = (seed: number): Rng => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)) };
};

/** Runs `prop` over `runs` seeded op lists; on failure, drops ops one at a time while it still fails, then throws. */
function forAllOps<Op>(name: string, gen: (rng: Rng) => Op, prop: (ops: readonly Op[]) => void, runs = 150, seed = 0xd4a66801): void {
  const rng = makeRng(seed);
  const fails = (ops: readonly Op[]): unknown => {
    try {
      prop(ops);
      return null;
    } catch (error) {
      return error;
    }
  };
  for (let run = 0; run < runs; run += 1) {
    let ops: readonly Op[] = Array.from({ length: rng.int(0, 24) }, () => gen(rng));
    let error = fails(ops);
    if (error === null) continue;
    for (let i = ops.length - 1; i >= 0; i -= 1) {
      const smaller = ops.filter((_, j) => j !== i);
      const again = fails(smaller);
      if (again !== null) [ops, error] = [smaller, again];
    }
    throw new Error(`property "${name}" failed (seed ${seed}, run ${run}); minimal ops:\n${JSON.stringify(ops)}\n${String(error)}`);
  }
}

const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[rng.int(0, xs.length - 1)] as T;

// ── Fixtures ────────────────────────────────────────────────────────────────

const IDS = ["a", "b", "c", "d"] as const;

const card = (id: string): Card => ({ id, kind: "md", title: id, rev: 1, frame: { x: 0, y: 0, w: 100, h: 80 }, order: 0 });

const emptyBoard = (): Board => ({ cards: IDS.map(card), frames: [], edges: [], marks: [], ink: [], seq: 0 });

const snapshots = <T>(h: History<T>): readonly T[] => [...h.past, h.present, ...h.future];

/** What `useBoardState.applyRemote` does to every snapshot for one SSE event. */
const applyRemote = (h: History<Board>, ev: DeskEvent): History<Board> => rebase(h, (b) => detachOrphanNotes(b, applyEvent(b, ev, new Set()) ?? b));

// ── Agent card writes survive local undo / redo ─────────────────────────────

type CardOp =
  | { readonly op: "move"; readonly id: string }
  | { readonly op: "remoteWrite"; readonly id: string }
  | { readonly op: "remoteDelete"; readonly id: string }
  | { readonly op: "undo" }
  | { readonly op: "redo" };

const cardOp = (rng: Rng): CardOp => {
  const op = pick(rng, ["move", "move", "remoteWrite", "remoteDelete", "undo", "undo", "redo"] as const);
  return op === "undo" || op === "redo" ? { op } : { op, id: pick(rng, IDS) };
};

describe("invariant: undo / redo never lose an agent's card write", () => {
  it("keeps the latest remote revision of every card in every snapshot", () => {
    forAllOps("remote-write-undo", cardOp, (ops) => {
      let h = createHistory(emptyBoard());
      let seq = 0;
      /** Latest remote rev per card id; `null` once remotely deleted. */
      const remote = new Map<string, number | null>();
      for (const op of ops) {
        if (op.op === "undo") h = undo(h);
        else if (op.op === "redo") h = redo(h);
        else if (op.op === "move") h = commit(h, moveCards(h.present, new Set([op.id]), 7, 3));
        else {
          seq += 1;
          const rev = seq + 1;
          const data = op.op === "remoteWrite" ? { card: { id: op.id, kind: "md", title: `agent ${rev}`, rev } } : { cardId: op.id };
          h = applyRemote(h, { seq, type: op.op === "remoteWrite" ? "card.written" : "card.deleted", data });
          remote.set(op.id, op.op === "remoteWrite" ? rev : null);
        }
        for (const snap of snapshots(h)) {
          for (const [id, rev] of remote) {
            const found = snap.cards.find((c) => c.id === id);
            if (rev === null) expect(found, `remotely deleted ${id} came back`).toBeUndefined();
            else expect(found?.rev, `agent write to ${id} lost`).toBe(rev);
          }
        }
      }
    });
  });
});

// ── Local notes, server adoption, echoes, refetches ─────────────────────────

type NoteOp =
  | { readonly op: "create"; readonly on: string | null }
  | { readonly op: "respond"; readonly pick: number }
  | { readonly op: "echo"; readonly pick: number }
  | { readonly op: "resolve"; readonly pick: number }
  | { readonly op: "refetch" }
  | { readonly op: "undo" }
  | { readonly op: "redo" }
  | { readonly op: "remoteDelete"; readonly id: string };

const noteOp = (rng: Rng): NoteOp => {
  const op = pick(rng, ["create", "create", "respond", "respond", "echo", "resolve", "refetch", "undo", "redo", "remoteDelete", "remoteDelete"] as const);
  if (op === "create") return { op, on: pick(rng, [null, ...IDS]) };
  if (op === "remoteDelete") return { op, id: pick(rng, IDS) };
  if (op === "refetch" || op === "undo" || op === "redo") return { op };
  return { op, pick: rng.int(0, 3) };
};

interface ServerNote {
  readonly localId: string;
  readonly mark: Mark;
}

interface NoteWorld {
  h: History<Board>;
  seq: number;
  local: number;
  /** POSTed notes the server committed, in id order; `responded` once the client adopted the reply. */
  readonly server: ServerNote[];
  readonly responded: Set<string>;
  readonly echoed: Set<string>;
  readonly deleted: Set<string>;
}

const serverWire = (note: ServerNote, world: NoteWorld): Record<string, unknown> => {
  const cardId = note.mark.cardId !== null && world.deleted.has(note.mark.cardId) ? null : note.mark.cardId;
  return { id: note.mark.id, cardId, status: "open", note: note.mark.note, target: { cardId, x: 0, y: 0, w: 0, h: 0 } };
};

const createNote = (world: NoteWorld, on: string | null): void => {
  if (on !== null && !world.h.present.cards.some((c) => c.id === on)) return;
  world.local += 1;
  const id = `local-${world.local}`;
  const mark: Mark = { id, label: `#${id}`, cardId: on, status: "open", note: { text: `n${world.local}`, dx: 4, dy: 4 } };
  const ink: InkShape = { id: `ink-${id}`, kind: "rect", seed: 1, x1: 0, y1: 0, x2: 1, y2: 1, markId: id };
  world.h = commit(world.h, { ...world.h.present, marks: [...world.h.present.marks, mark], ink: [...world.h.present.ink, ink] });
  world.server.push({ localId: id, mark: { ...mark, id: `m${world.server.length + 1}` } });
};

/** The server's reply to a POST: the committed mark, detached if its card was deleted meanwhile. */
const serverMark = (note: ServerNote, world: NoteWorld): Mark => {
  const cardId = serverWire(note, world).cardId as string | null;
  const { targetRef: _ref, ...rest } = note.mark;
  return cardId === null ? { ...rest, cardId } : note.mark;
};

const respond = (world: NoteWorld, i: number): void => {
  const note = world.server.filter((n) => !world.responded.has(n.localId))[i % 4];
  if (note === undefined) return;
  world.responded.add(note.localId);
  // The reply is the mark as committed, so it may still pin a card another tab deleted before the reply landed.
  world.h = rebase(world.h, (b) => adoptServerMark(b, note.localId, new Set(), note.mark));
};

const echo = (world: NoteWorld, i: number): void => {
  const note = world.server.filter((n) => !world.echoed.has(n.localId))[i % 4];
  if (note === undefined) return;
  world.echoed.add(note.localId);
  world.seq += 1;
  world.h = applyRemote(world.h, { seq: world.seq, type: "mark.created", data: { mark: serverWire(note, world) } });
};

const refetch = (world: NoteWorld): void => {
  world.seq += 1;
  const server: Board = {
    ...emptyBoard(),
    cards: emptyBoard().cards.filter((c) => !world.deleted.has(c.id)),
    marks: world.server.map((n) => serverMark(n, world)),
    seq: world.seq,
  };
  world.h = rebase(world.h, (b) => detachOrphanNotes(b, mergeServerBoard(b, server, new Set())));
};

const runNoteOp = (world: NoteWorld, op: NoteOp): void => {
  if (op.op === "create") createNote(world, op.on);
  else if (op.op === "respond") respond(world, op.pick);
  else if (op.op === "echo") echo(world, op.pick);
  else if (op.op === "refetch") refetch(world);
  else if (op.op === "undo") world.h = undo(world.h);
  else if (op.op === "redo") world.h = redo(world.h);
  else if (op.op === "resolve") {
    const open = world.h.present.marks.filter((m) => m.status === "open");
    const target = open[op.pick % Math.max(1, open.length)];
    if (target !== undefined) world.h = commit(world.h, resolveNotes(world.h.present, new Set([noteKey(target)])));
  } else {
    world.deleted.add(op.id);
    world.seq += 1;
    world.h = applyRemote(world.h, { seq: world.seq, type: "card.deleted", data: { cardId: op.id } });
  }
};

/** Pending = POSTed but not yet answered: its local id may still sit beside the server's copy until adoption. */
const assertNotes = (world: NoteWorld): void => {
  const pending = new Set(world.server.filter((n) => !world.responded.has(n.localId)).flatMap((n) => [n.localId, n.mark.id]));
  for (const snap of snapshots(world.h)) {
    const ids = snap.marks.map((m) => m.id);
    expect(new Set(ids).size, `duplicate mark id in ${ids.join(", ")}`).toBe(ids.length);
    const settled = snap.marks.filter((m) => !pending.has(m.id)).map(noteKey);
    expect(new Set(settled).size, `one note shown twice: ${ids.join(", ")}`).toBe(settled.length);
    for (const n of world.server) {
      if (world.responded.has(n.localId)) expect(ids, `${n.localId} never adopted`).not.toContain(n.localId);
    }
    const cards = new Set(snap.cards.map((c) => c.id));
    for (const m of snap.marks) {
      if (m.cardId !== null) expect(cards.has(m.cardId), `${m.id} pinned to missing card ${m.cardId}`).toBe(true);
    }
    const marks = new Set(ids);
    for (const s of snap.ink) if (s.markId !== undefined) expect(marks.has(s.markId), `ink orphaned from ${s.markId}`).toBe(true);
  }
};

const notesHold = (ops: readonly NoteOp[]): void => {
  const world: NoteWorld = {
    h: createHistory(emptyBoard()),
    seq: 0,
    local: 0,
    server: [],
    responded: new Set(),
    echoed: new Set(),
    deleted: new Set(),
  };
  for (const op of ops) {
    runNoteOp(world, op);
    assertNotes(world);
  }
};

describe("invariant: local → server note adoption never orphans or duplicates a mark", () => {
  it("keeps a note detached when its card is deleted before the POST reply lands", () => {
    notesHold([{ op: "create", on: "a" }, { op: "remoteDelete", id: "a" }, { op: "respond", pick: 0 }]);
  });

  it("holds across creates, POST replies, SSE echoes, refetches, resolves, deletes, and undo / redo", () => {
    forAllOps("note-adoption", noteOp, notesHold);
  });
});

// ── applyEvent is idempotent and order-safe per seq ─────────────────────────

describe("invariant: replaying an SSE event changes nothing", () => {
  it("applies each card or mark event once, whatever is replayed", () => {
    forAllOps(
      "sse-replay",
      (rng): DeskEvent =>
        rng.int(0, 1) === 0
          ? { seq: rng.int(1, 12), type: "card.written", data: { card: { id: pick(rng, IDS), rev: rng.int(2, 9) } } }
          : { seq: rng.int(1, 12), type: "mark.created", data: { mark: { id: `m${rng.int(1, 4)}`, cardId: null, status: "open" } } },
      (events) => {
        let board = emptyBoard();
        for (const ev of events) {
          const once = applyEvent(board, ev, new Set()) ?? board;
          expect(applyEvent(once, ev, new Set()) ?? once).toEqual(once);
          board = once;
          expect(new Set(board.marks.map((m) => m.id)).size).toBe(board.marks.length);
          expect(new Set(board.cards.map((c) => c.id)).size).toBe(board.cards.length);
        }
      },
    );
  });
});

// ── VersionedHistory matches eager rebase across live SSE, refreshes & undo/redo ──

type MixedOp =
  | { readonly op: "move"; readonly id: string; readonly dx: number }
  | { readonly op: "draw"; readonly id: string }
  | { readonly op: "erase"; readonly id: string }
  | { readonly op: "remoteWrite"; readonly id: string }
  | { readonly op: "remoteMove"; readonly id: string; readonly x: number }
  | { readonly op: "remoteDelete"; readonly id: string }
  | { readonly op: "remoteRefresh"; readonly addInk: string | null }
  | { readonly op: "undo" }
  | { readonly op: "redo" };

const mixedOp = (rng: Rng): MixedOp => {
  const op = pick(rng, [
    "move",
    "move",
    "draw",
    "erase",
    "remoteWrite",
    "remoteMove",
    "remoteDelete",
    "remoteRefresh",
    "undo",
    "undo",
    "redo",
  ] as const);
  if (op === "undo" || op === "redo") return { op };
  if (op === "move") return { op, id: pick(rng, IDS), dx: rng.int(1, 20) };
  if (op === "draw" || op === "erase") return { op, id: `local-s-${rng.int(1, 3)}` };
  if (op === "remoteMove") return { op, id: pick(rng, IDS), x: rng.int(0, 4) * 50 };
  if (op === "remoteRefresh") return { op, addInk: rng.int(0, 1) === 0 ? null : `agent-s-${rng.int(1, 2)}` };
  return { op, id: pick(rng, IDS) };
};

const boardWithBindingsAndNotes = (): Board => {
  const base = emptyBoard();
  const arrow: InkShape = {
    id: "bound-arrow",
    seed: 1,
    kind: "arrow",
    x1: 100,
    y1: 40,
    x2: 0,
    y2: 40,
    startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
    endBinding: { targetKind: "card", targetId: "b", anchor: "w" },
  };
  const pinnedNote: Mark = {
    id: "m-a",
    label: "#m-a",
    cardId: "a",
    targetRef: { kind: "card", id: "a" },
    status: "open",
    note: { text: "watch a", dx: 12, dy: 8 },
  };
  return resolveBindings({
    ...base,
    edges: [{ id: "a->b", from: "a", to: "b" }],
    ink: [arrow],
    marks: [pinnedNote],
  });
};

describe("invariant: versioned dormant history matches eager rebase across live updates and undo/redo", () => {
  it("preserves remote updates, local undo, bindings, and orphan notes identically", () => {
    forAllOps("versioned-vs-eager", mixedOp, (ops) => {
      const start = boardWithBindingsAndNotes();
      let eager = createHistory(start);
      let versioned = createVersionedHistory(start, EMPTY_REMOTE_REBASE);
      let seq = 0;
      const emptySet = new Set<string>();
      let syncedCanvas = { ink: start.ink, frames: start.frames };

      const settle = (prev: Board, next: Board): Board => resolveBindingsFrom(prev, detachOrphanNotes(prev, next));

      const checkMatch = (actual: Board, expected: Board): void => {
        expect(actual.cards).toEqual(expected.cards);
        expect(actual.frames).toEqual(expected.frames);
        expect(actual.edges).toEqual(expected.edges);
        expect(actual.primitives ?? []).toEqual(expected.primitives ?? []);
        expect(actual.seq).toEqual(expected.seq);
        expect(actual.marks.map((m) => [m.id, m.cardId, m.targetRef, m.status, m.note?.text])).toEqual(
          expected.marks.map((m) => [m.id, m.cardId, m.targetRef, m.status, m.note?.text]),
        );
        expect(actual.ink.map((s) => [s.id, s.kind, "startBinding" in s ? s.startBinding : undefined, "endBinding" in s ? s.endBinding : undefined])).toEqual(
          expected.ink.map((s) => [s.id, s.kind, "startBinding" in s ? s.startBinding : undefined, "endBinding" in s ? s.endBinding : undefined]),
        );
        for (let i = 0; i < actual.ink.length; i++) {
          const a = actual.ink[i]!;
          const e = expected.ink[i]!;
          if ("x1" in a && "x1" in e) {
            if (a.startBinding) expect([a.x1, a.y1]).toEqual([e.x1, e.y1]);
            if (a.endBinding) expect([a.x2, a.y2]).toEqual([e.x2, e.y2]);
          }
        }
        expect(resolveBindings(actual)).toBe(actual);
        const liveCards = new Set(actual.cards.map((c) => c.id));
        for (const m of actual.marks) {
          if (m.cardId !== null) expect(liveCards.has(m.cardId)).toBe(true);
        }
      };

      for (const op of ops) {
        if (op.op === "undo") {
          eager = undo(eager);
          versioned = stepVersioned(versioned, "undo", reconcileBoard);
        } else if (op.op === "redo") {
          eager = redo(eager);
          versioned = stepVersioned(versioned, "redo", reconcileBoard);
        } else if (op.op === "move") {
          const next = settle(eager.present, moveCards(eager.present, new Set([op.id]), op.dx, 0));
          eager = commit(eager, next);
          versioned = commitVersioned(versioned, next);
          syncedCanvas = { ink: versioned.present.ink, frames: versioned.present.frames };
        } else if (op.op === "draw") {
          const shape: InkShape = { id: op.id, seed: 2, kind: "rect", x1: 0, y1: 0, x2: 40, y2: 40 };
          const ink = eager.present.ink.some((s) => s.id === op.id) ? eager.present.ink : [...eager.present.ink, shape];
          const next = settle(eager.present, { ...eager.present, ink });
          eager = commit(eager, next);
          versioned = commitVersioned(versioned, next);
          syncedCanvas = { ink: versioned.present.ink, frames: versioned.present.frames };
        } else if (op.op === "erase") {
          const ink = eager.present.ink.filter((s) => s.id !== op.id);
          const next = settle(eager.present, { ...eager.present, ink });
          eager = commit(eager, next);
          versioned = commitVersioned(versioned, next);
          syncedCanvas = { ink: versioned.present.ink, frames: versioned.present.frames };
        } else if (op.op === "remoteWrite" || op.op === "remoteMove" || op.op === "remoteDelete") {
          seq += 1;
          const ev: DeskEvent =
            op.op === "remoteWrite"
              ? { seq, type: "card.written", data: { card: { id: op.id, kind: "md", title: `v${seq}`, rev: seq + 1 } } }
              : op.op === "remoteMove"
                ? { seq, type: "card.placed", data: { cardId: op.id, x: op.x } }
                : { seq, type: "card.deleted", data: { cardId: op.id } };
          eager = rebase(eager, (b) => settle(b, applyEvent(b, ev, emptySet) ?? b));
          const applied = applyEvent(versioned.present, ev, emptySet) ?? versioned.present;
          const nextPresent = settle(versioned.present, applied);
          const hasDormant = versioned.past.length > 0 || versioned.future.length > 0;
          const nextVersion = hasDormant ? versioned.version + 1 : versioned.version;
          const nextRemote = hasDormant
            ? recordRemoteBoardDiff(versioned.remote, nextVersion, versioned.present, applied, emptySet)
            : versioned.remote;
          versioned = replacePresent(versioned, nextPresent, nextRemote, hasDormant && nextRemote !== versioned.remote);
        } else {
          seq += 1;
          const extraInk: InkShape | null = op.addInk
            ? { id: op.addInk, seed: 3, kind: "rect", x1: 10, y1: 10, x2: 50, y2: 50 }
            : null;
          const serverInk =
            extraInk && !syncedCanvas.ink.some((s) => s.id === extraInk.id)
              ? [...syncedCanvas.ink, extraInk]
              : syncedCanvas.ink;
          const server: Board = {
            ...versioned.present,
            seq,
            ink: serverInk,
          };
          const keepCanvas = extraInk === null;
          const refresh = boardRefresh(eager.present, syncedCanvas, server, keepCanvas, emptySet, emptySet);
          eager = rebase(eager, (b) => settle(b, refresh(b)));
          const merged = mergeServerBoard(versioned.present, server, emptySet, keepCanvas ? "local" : "server", emptySet);
          const nextPresent = settle(versioned.present, merged);
          const hasDormant = versioned.past.length > 0 || versioned.future.length > 0;
          const nextVersion = hasDormant ? versioned.version + 1 : versioned.version;
          const nextRemote = hasDormant
            ? recordRemoteRefresh(versioned.remote, nextVersion, versioned.present, syncedCanvas, server, merged, keepCanvas, emptySet)
            : versioned.remote;
          if (!keepCanvas) syncedCanvas = { ink: server.ink, frames: server.frames };
          versioned = replacePresent(versioned, nextPresent, nextRemote, hasDormant && nextRemote !== versioned.remote);
        }

        checkMatch(versioned.present, eager.present);
      }

      // Walk all the way back through undo and forward through redo: every snapshot must match eager.
      while (eager.past.length > 0) {
        eager = undo(eager);
        versioned = stepVersioned(versioned, "undo", reconcileBoard);
        checkMatch(versioned.present, eager.present);
      }
      while (eager.future.length > 0) {
        eager = redo(eager);
        versioned = stepVersioned(versioned, "redo", reconcileBoard);
        checkMatch(versioned.present, eager.present);
      }
    }, 300);
  });
});
