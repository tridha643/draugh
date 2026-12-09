import { describe, expect, it } from "vitest";
import type { Board, Card, InkShape, Mark } from "../types";
import { applyEvent, mergeServerBoard, type DeskEvent } from "./boardSync";
import { commit, createHistory, moveCards, rebase, redo, undo, type History } from "./interaction";
import { adoptServerMark, detachOrphanNotes, noteKey, resolveNotes } from "./notes";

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

const card = (id: string): Card => ({ id, kind: "md", title: id, rev: 1, frame: { x: 0, y: 0, w: 100, h: 80 }, order: `a${id}` });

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
