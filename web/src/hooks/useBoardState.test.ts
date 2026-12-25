// @vitest-environment happy-dom
import { createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEngine, setEngine } from "../host";
import { savedCanvas } from "../testCanvas";
import type { Board, Card, InkShape, Mark } from "../types";
import { useBoardState } from "./useBoardState";

type BoardState = ReturnType<typeof useBoardState>;

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const SHAPE: InkShape = { id: "ink-box", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 120, y2: 80 };

function fakeServer(initialMarks: readonly object[] = []) {
  const sent: Sent[] = [];
  const rejected = new Set<string>();
  const lost = new Set<string>();
  const held = new Map<string, Promise<void>>();
  const marks = new Map<string, object>();
  const reply = (route: string, body: Record<string, unknown>, key: string): unknown => {
    if (route === "GET /v1/board") return { cards: [], marks: initialMarks, ink: [], frames: [], seq: 1 };
    if (route === "POST /v1/marks") {
      const id = `m${marks.size + 1}`;
      const mark = marks.get(key) ?? { id, label: `#${id}`, status: "open", text: body.text, target: body.target, anchor: body.anchor };
      marks.set(key, mark);
      return mark;
    }
    if (route === "POST /v1/feedback/submit") {
      const markIds = Array.isArray(body.markIds) ? body.markIds : ["m1"];
      return { seq: 9, submittedAt: "2026-12-09T10:00:00.000Z", markIds, count: markIds.length };
    }
    return {};
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = url.replace(/\/v1\/marks\/.+$/, "/v1/marks/:id");
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    sent.push({ method, path, body });
    await held.get(`${method} ${path}`);
    if (rejected.has(`${method} ${path}`)) return new Response("rejected", { status: 400 });
    const answer = JSON.stringify(reply(`${method} ${path}`, body, new Headers(init?.headers).get("Idempotency-Key") ?? ""));
    if (lost.delete(`${method} ${path}`)) throw new TypeError("connection reset");
    return new Response(answer, { status: 200 });
  });
  return {
    sent,
    rejected,
    lost,
    marks,
    routes: (): string[] => sent.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`),
    hold(route: string): () => void {
      let release = (): void => undefined;
      held.set(route, new Promise<void>((resolve) => (release = resolve)));
      return () => {
        held.delete(route);
        release();
      };
    },
  };
}

function liveServer(...ids: string[]) {
  let seq = 1;
  let cards = ids.map((id) => ({ id, title: id, kind: "html", rev: 1, frame: { x: 0, y: 0, w: 480, h: 380 } }));
  let canvas: Pick<Board, "ink" | "frames"> = { ink: [], frames: [] };
  let holdSaves = false;
  const saves: { readonly lands: (echo?: boolean) => void; readonly answers: (status?: number) => void }[] = [];
  let held: Promise<void> | null = null;
  let emit = (_type: string, _cardId: string, _seq?: number): void => undefined;
  vi.stubGlobal("EventSource", class {
    onmessage: ((message: { type: string; data: string; lastEventId: string }) => void) | null = null;
    constructor() {
      emit = (type, cardId, at = seq) => this.onmessage?.({ type, data: JSON.stringify({ seq: at, type, cardId }), lastEventId: String(at) });
    }
    addEventListener(): void {}
    close(): void {}
  });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      seq++;
      const frame = JSON.parse(String(init.body)) as object;
      cards = cards.map((c) => (url.includes(`/${c.id}/`) ? { ...c, frame: { ...c.frame, ...frame } } : c));
      return Response.json({ seq });
    }
    if (url === "/v1/board/canvas") {
      const lands = (echo = true): void => {
        seq++;
        canvas = savedCanvas(canvas, JSON.parse(String(init?.body)));
        if (echo) emit("canvas.updated", "");
      };
      if (holdSaves) return new Promise((resolve) => saves.push({ lands, answers: (status = 200) => resolve(new Response("{}", { status })) }));
      lands();
      return Response.json({ seq });
    }
    if (url === "/v1/feedback/submit") return Response.json({ seq: ++seq, submittedAt: "2026-12-09T10:00:00.000Z", markIds: ["m1"] });
    const snapshot = { cards, seq, ...canvas };
    await held;
    return Response.json(snapshot);
  });
  return {
    x: (id: string) => cards.find((c) => c.id === id)?.frame.x,
    deleted: (id: string) => {
      seq++;
      cards = cards.filter((c) => c.id !== id);
      emit("card.deleted", id);
    },
    revised: (id: string) => {
      seq++;
      cards = cards.map((c) => (c.id === id ? { ...c, rev: c.rev + 1 } : c));
      emit("card.written", id);
    },
    slowRead(): () => void {
      let answer = (): void => undefined;
      held = new Promise((resolve) => (answer = resolve));
      seq++;
      emit("card.written", "other");
      return () => {
        held = null;
        answer();
      };
    },
    ink: () => canvas.ink,
    agentDraws: (shape: InkShape) => {
      seq++;
      canvas = { ...canvas, ink: [...canvas.ink, shape] };
      emit("canvas.updated", "");
    },
    holdSaves: () => {
      holdSaves = true;
      return saves;
    },
    echo: (id: string) => emit("card.placed", id),
    addsCard(id: string): () => void {
      const written = ++seq;
      cards = [...cards, { ...cards[0]!, id }];
      return () => emit("card.written", id, written);
    },
  };
}

let root: Root | null = null;

async function mountBoard(strict = false): Promise<{ readonly now: () => BoardState }> {
  let latest: BoardState | null = null;
  function Harness(): null {
    latest = useBoardState("main", () => undefined);
    return null;
  }
  root = createRoot(document.createElement("div"));
  const board = createElement(Harness);
  flushSync(() => root?.render(strict ? createElement(StrictMode, null, board) : board));
  const now = (): BoardState => {
    if (!latest) throw new Error("board state not mounted");
    return latest;
  };
  await vi.waitFor(() => expect(now().client.online).toBe(true));
  return { now };
}

const note = (id: string, text: string, pin: Partial<Mark> = {}): Mark => ({ id, label: "#m1", cardId: null, status: "open", note: { text, dx: 40, dy: 40 }, ...pin });

const addNote = (state: BoardState, mark: Mark, ink: readonly InkShape[] = []): void => {
  const present = state.present();
  flushSync(() => state.commitBoard({ ...present, marks: [...present.marks, mark], ink: ink.length > 0 ? [...present.ink, ...ink] : present.ink }));
};

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.stubGlobal("EventSource", undefined);
});

afterEach(async () => {
  flushSync(() => root?.unmount());
  root = null;
  // why: saves flushed on unmount can queue a board read that still needs the fake server.
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

it("does not signal readiness to a new viewer when the old board finishes loading", async () => {
  const server = fakeServer();
  const release = server.hold("GET /v1/board");
  function Harness(): null {
    useBoardState("main", () => undefined);
    return null;
  }
  const old = createRoot(document.createElement("div"));
  flushSync(() => old.render(createElement(Harness)));
  old.unmount();
  expect(server.sent).toHaveLength(1);
  const onReady = vi.fn();
  setEngine({ onReady }, null);
  try {
    release();
    await settle();
    expect(onReady).not.toHaveBeenCalled();
  } finally {
    resetEngine();
  }
});

it("ignores the discarded Strict Mode load when it arrives after a local edit", async () => {
  let finish!: (value: Response) => void;
  const first = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const fetch = vi.fn(async (_url: string) => Response.json({}))
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce(Response.json({ cards: [], seq: 2 }));
  vi.stubGlobal("fetch", fetch);
  const { now } = await mountBoard(true);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/v1/board", "/v1/board", "/v1/reservations"]);
  flushSync(() => now().commitBoard({ ...now().present(), ink: [SHAPE] }));
  finish(Response.json({ cards: [], seq: 1, readonly: true }));
  await settle();
  expect(now().present().seq).toBe(2);
  expect(now().present().ink).toEqual([SHAPE]);
  expect(now().canUndo).toBe(true);
  expect(now().client.readonly).toBe(false);
});

it.each(["bob@desk", null])("refreshes but stops editing when the writable owner changes to %s", async (owner) => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ seq: 1 }, { headers: { "X-Draugh-Layout-Owner": "ann@desk" } }))
    .mockImplementation(async () => Response.json({ seq: 5, readonly: !owner, cards: [{ id: "new" }] },
      { headers: owner ? { "X-Draugh-Layout-Owner": owner } : {} }));
  vi.stubGlobal("fetch", fetch);
  const { now } = await mountBoard();
  flushSync(() => now().commitBoard({ ...now().present(), ink: [SHAPE] }));
  const key = sessionStorage.key(0)!;
  const backup = sessionStorage.getItem(key);
  expect(key).toContain("ann@desk");
  await now().refresh();
  await vi.waitFor(() => expect(now().readonly).toBe(true));
  expect(now().board).toMatchObject({ seq: 5, cards: [{ id: "new" }], ink: [] });
  expect(now().client.layout.snapshot()).toBe(owner ? "account-changed" : null);
  flushSync(() => now().commitBoard({ ...now().present(), ink: [SHAPE] }));
  expect(now().present().ink).toEqual([]);
  expect(now().canUndo).toBe(false);
  await now().refresh();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/v1/board", "/v1/reservations", "/v1/board", "/v1/board"]);
  expect(sessionStorage.getItem(key)).toBe(backup);
  expect(sessionStorage.length).toBe(1);
});

it("uses the latest inline event as the base and freezes it while layout edits are pending", async () => {
  let emit!: (seq: number) => void;
  vi.stubGlobal("EventSource", class {
    onmessage?: (message: object) => void;
    constructor() {
      emit = (seq) => this.onmessage?.({ type: "card.frame", lastEventId: String(seq),
        data: JSON.stringify({ seq, type: "card.frame", cardId: "hero", frame: { x: seq } }) });
    }
    addEventListener(): void {}
    close(): void {}
  });
  vi.stubGlobal("fetch", async () => Response.json({ seq: 1, cards: [{ id: "hero" }] },
    { headers: { "X-Draugh-Layout-Owner": "ann@desk" } }));
  const { now } = await mountBoard();
  flushSync(() => emit(2));
  expect(now().present().seq).toBe(2);
  flushSync(() => now().commitBoard({ ...now().present(), ink: [SHAPE] }));
  flushSync(() => emit(3));
  expect(now().present().seq).toBe(3);
  flushSync(() => now().commitBoard({ ...now().present(), ink: [SHAPE, { ...SHAPE, id: "second" }] }));
  expect(JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!).seq).toBe(2);
});

it("keeps a move undoable after a save echo while accepting another editor's moves", async () => {
  const card = { id: "a", title: "A", kind: "html" as const, rev: 1, order: 0, frame: { x: 0, y: 0, w: 480, h: 380 } };
  const moved = { ...card, frame: { ...card.frame, x: 5024, y: 3024, w: 700, h: 500, heightMode: "fixed" as const } };
  let remote = card;
  vi.stubGlobal("fetch", async () => Response.json({ cards: [remote], seq: 1 }));
  const { now } = await mountBoard();
  flushSync(() => now().commitBoard({ ...now().present(), cards: [moved], ink: [SHAPE] }));
  remote = moved;
  await now().refresh();
  flushSync(() => now().undo());
  expect(now().present().cards[0]?.frame).toEqual(card.frame);
  expect(now().present().ink).toEqual([]);
  remote = { ...card, frame: { ...card.frame, x: 900 } };
  await now().refresh();
  flushSync(() => now().redo());
  expect(now().present().cards[0]?.frame.x).toBe(900);
});

it("undo restores a deleted card and its arrow binding", async () => {
  const server = liveServer("plan");
  const { now } = await mountBoard();
  const startBinding = { targetKind: "card", targetId: "plan", anchor: "e" } as const;
  const arrow: InkShape = { ...SHAPE, kind: "arrow", startBinding };
  flushSync(() => now().commitBoard({ ...now().present(), ink: [arrow] }));
  flushSync(() => now().deleteCardsLater(now().present(), new Set(["plan"])));
  expect(now().present().ink[0]).not.toHaveProperty("startBinding");
  flushSync(() => now().restoreCards());
  expect(now().present().ink[0]).toMatchObject({ startBinding });
  await vi.waitFor(() => expect(server.ink()[0]).toMatchObject({ startBinding }));
});

it.each(["immediate", "deferred"])("%s deletion removes the card on the server", async (mode) => {
  const id = "plan";
  const deletes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") deletes.push(url);
    return Response.json({ cards: deletes.includes(`/v1/cards/${id}`) ? [] : [{ id }], seq: 1 });
  });
  const { now } = await mountBoard();
  const ids = new Set([id]);
  if (mode === "immediate") flushSync(() => now().deleteCards(ids));
  else {
    flushSync(() => now().deleteCardsLater(now().present(), ids));
    expect(deletes).toEqual([]);
    flushSync(() => now().flushCardDeletes());
  }
  await now().refresh();
  expect(deletes).toEqual(["/v1/cards/plan"]);
  expect(now().present().cards).toEqual([]);
});

it("saves moves and auto-fit for a card", async () => {
  const server = fakeServer();
  const { now } = await mountBoard();
  const saved: Card = { id: "plan", title: "Plan", kind: "html", rev: 1, order: 0, frame: { x: 0, y: 0, w: 400, h: 300, heightMode: "auto" } };
  flushSync(() => now().commitBoard({ ...now().present(), cards: [saved] }));
  const moved = now().present().cards.map((c) => ({ ...c, frame: { ...c.frame, y: 10 } }));
  flushSync(() => now().commitBoard({ ...now().present(), cards: moved }));
  await now().client.cardWritesSettled();
  for (const card of moved) flushSync(() => now().applyAutoFitHeight(card.id, 500));
  window.dispatchEvent(new Event("pagehide"));
  expect(server.routes()).toEqual(["PATCH /v1/cards/plan/frame", "PATCH /v1/cards/plan/frame"]);
  expect(server.sent.at(-1)?.body).toEqual({ h: 500, reason: "autofit" });
  await now().client.cardWritesSettled();
});

describe("undoing a card delete after someone else changed the card", () => {
  const cardsAfterUndo = async (change: "revised" | "deleted") => {
    const server = liveServer("a", "b");
    const { now } = await mountBoard();
    flushSync(() => now().deleteCardsLater(now().present(), new Set(["a"])));
    server[change]("a");
    await settle();
    expect(now().present().cards.map((c) => c.id)).toEqual(["b"]);
    flushSync(() => now().restoreCards());
    await settle();
    return now().present().cards.map((c) => [c.id, c.rev]).sort();
  };

  it("shows the newest revision", async () => expect(await cardsAfterUndo("revised")).toEqual([["a", 2], ["b", 1]]));

  it("leaves a deleted card deleted", async () => expect(await cardsAfterUndo("deleted")).toEqual([["b", 1]]));
});

describe("saving the canvas while others draw", () => {
  const box = (id: string, x2 = 90): InkShape => ({ id, seed: 1, kind: "rect", x1: 0, y1: 0, x2, y2: 90 });
  const ids = (items: readonly { readonly id: string }[]): string[] => items.map((item) => item.id).sort();
  const draw = (state: BoardState, ...ink: InkShape[]): void => {
    const present = state.present();
    flushSync(() => state.commitBoard({ ...present, ink: [...present.ink.filter((s) => !ink.some((next) => next.id === s.id)), ...ink] }));
  };

  it("backs up the diff before debounce, keeps a later undo through the response and offers recovery on reload", async () => {
    const saves: ((response: Response) => void)[] = [];
    const existing = box("keep");
    const headers = { "X-Draugh-Layout-Owner": "tri@mac" };
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return new Promise<Response>((resolve) => saves.push(resolve));
      return Response.json(saves.length ? { seq: 2, ink: [existing, SHAPE] } : { seq: 1, ink: [existing] }, { headers });
    });
    const { now } = await mountBoard();
    const stored = () => JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!);
    draw(now(), SHAPE);
    expect(saves).toHaveLength(0);
    expect(stored().canvas.upsertShapes).toEqual([SHAPE]);
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    flushSync(() => now().undo());
    expect(stored().canvas.deleteShapeIds).toEqual([SHAPE.id]);
    saves[0]!(Response.json({ seq: 2 }));
    await vi.waitFor(() => expect(stored().seq).toBe(2));
    expect(stored().canvas.deleteShapeIds).toEqual([SHAPE.id]);
    flushSync(() => root?.unmount());
    saves[1]!(new Response(null, { status: 403 }));
    const reloaded = await mountBoard();
    expect(reloaded.now().client.layout.snapshot()).toMatchObject({ raw: JSON.stringify(stored()) });
    expect(saves).toHaveLength(2);
    expect(reloaded.now().present().ink).toEqual([existing, SHAPE]);
  });

  it("retains the undo of a pagehide copy until the final ordered save answers", async () => {
    const saves: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return new Promise<Response>((resolve) => saves.push(resolve));
      return Response.json({ seq: 1 }, { headers: { "X-Draugh-Layout-Owner": "tri@mac" } });
    });
    const { now } = await mountBoard();
    draw(now(), box("first"));
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    draw(now(), box("extra"));
    window.dispatchEvent(new Event("pagehide"));
    flushSync(() => now().undo());
    saves[0]!(Response.json({ seq: 2 }));
    await settle();
    const raw = sessionStorage.getItem(sessionStorage.key(0)!)!;
    expect(JSON.parse(raw).canvas.deleteShapeIds).toContain("extra");
    saves[1]!(Response.json({ seq: 3 }));
    await vi.waitFor(() => expect(saves).toHaveLength(3));
    saves[2]!(Response.json({ seq: 4 }));
    await vi.waitFor(() => expect(sessionStorage.length).toBe(0));
  });

  it.each(["create", "erase", "redo"])("preserves local %s history across an unrelated agent draw", async (action) => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    draw(now(), box("mine"));
    await vi.waitFor(() => expect(ids(server.ink())).toEqual(["mine"]));
    if (action !== "create") {
      flushSync(() => {
        if (action === "erase") now().commitBoard({ ...now().present(), ink: [] });
        else now().undo();
      });
      await vi.waitFor(() => expect(server.ink()).toHaveLength(0));
    }
    server.agentDraws(box("theirs"));
    await vi.waitFor(() => expect(ids(now().present().ink)).toContain("theirs"));
    flushSync(() => action === "redo" ? now().redo() : now().undo());
    const expected = action === "create" ? ["theirs"] : ["mine", "theirs"];
    expect(ids(now().present().ink)).toEqual(expected);
    await vi.waitFor(() => expect(ids(server.ink())).toEqual(expected));
  });

  it("keeps an agent's drawing made just before the save goes out", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    draw(now(), box("mine"));
    server.agentDraws(box("theirs"));
    await vi.waitFor(() => expect(ids(server.ink())).toEqual(["mine", "theirs"]));
    await vi.waitFor(() => expect(ids(now().present().ink)).toEqual(["mine", "theirs"]));
  });

  it("keeps a saved shape when a Board read from before the save lands after it", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    const saves = server.holdSaves();
    draw(now(), box("mine"));
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    const answerRead = server.slowRead();
    await settle();
    saves[0]!.lands(false);
    saves[0]!.answers();
    await settle();
    answerRead();
    await settle();
    expect(ids(now().present().ink)).toEqual(["mine"]);
  });

  it("keeps an agent's second highlight while fitting its first", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    server.agentDraws(box("first"));
    await vi.waitFor(() => expect(ids(now().present().ink)).toEqual(["first"]));
    flushSync(() => now().fitShapes([box("first", 120)]));
    server.agentDraws(box("second"));
    await vi.waitFor(() => expect(server.ink()[0]).toMatchObject({ x2: 120 }));
    expect(ids(server.ink())).toEqual(["first", "second"]);
  });

  it("shows an agent's drawing made while the save's reply was slow", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    const saves = server.holdSaves();
    draw(now(), box("mine"));
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    saves[0]!.lands();
    server.agentDraws(box("theirs"));
    await settle();
    saves[0]!.answers();
    await vi.waitFor(() => expect(ids(now().present().ink)).toEqual(["mine", "theirs"]));
  });

  it("ends with the newest shape when the tab hides during a save and that save lands last", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    const saves = server.holdSaves();
    draw(now(), box("mine", 10));
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    draw(now(), box("mine", 20));
    window.dispatchEvent(new Event("pagehide"));
    expect(saves).toHaveLength(2);
    for (const save of [saves[1]!, saves[0]!]) {
      save.lands();
      save.answers();
      await settle();
    }
    saves[2]?.lands();
    expect(server.ink()).toMatchObject([{ id: "mine", x2: 20 }]);
  });

  it("removes a shape undone after its save landed but was reported as failed", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    const saves = server.holdSaves();
    draw(now(), box("mine"));
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    saves[0]!.lands();
    saves[0]!.answers(400);
    await settle();
    flushSync(() => now().undo());
    await vi.waitFor(() => expect(saves).toHaveLength(2));
    saves[1]!.lands();
    expect(server.ink()).toEqual([]);
  });

  it("puts an erased shape back under the others on undo", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    draw(now(), box("under"), box("over"));
    await vi.waitFor(() => expect(server.ink()).toHaveLength(2));
    await settle();
    flushSync(() => now().commitBoard({ ...now().present(), ink: [box("over")] }));
    await vi.waitFor(() => expect(server.ink()).toHaveLength(1));
    await settle();
    flushSync(() => now().undo());
    await vi.waitFor(() => expect(server.ink().map((s) => s.id)).toEqual(["under", "over"]));
  });
});

describe("a Board read that newer changes overtake", () => {
  const moveBy = (state: BoardState, id: string, dx: number): void => {
    const present = state.present();
    const cards = present.cards.map((c) => (c.id === id ? { ...c, frame: { ...c.frame, x: c.frame.x + dx } } : c));
    flushSync(() => state.commitBoard({ ...present, cards }));
  };

  it("keeps a deleted card gone", async () => {
    const server = liveServer("a", "b");
    const { now } = await mountBoard();
    const answer = server.slowRead();
    server.deleted("a");
    expect(now().present().cards.map((c) => c.id)).toEqual(["b"]);
    answer();
    await settle();
    expect(now().present().cards.map((c) => c.id)).toEqual(["b"]);
  });

  it("keeps every nudge, and undo", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    moveBy(now(), "a", 10);
    await settle();
    const answer = server.slowRead();
    await settle();
    moveBy(now(), "a", 10);
    await settle();
    answer();
    await settle();
    moveBy(now(), "a", 10);
    await settle();
    server.echo("a");
    await settle();
    expect([server.x("a"), now().present().cards[0]?.frame.x]).toEqual([30, 30]);
    flushSync(() => now().undo());
    expect(now().present().cards[0]?.frame.x).toBe(20);
  });
});

it("keeps the Board when the read after a restore fails", async () => {
  const card = { id: "a", title: "A", kind: "html" as const, rev: 1, frame: { x: 0, y: 0, w: 480, h: 380 } };
  let restored = false;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/v1/board/restore") {
      restored = true;
      return Response.json({ sha: "abc1234", seq: 2 });
    }
    return restored ? new Response(null, { status: 503 }) : Response.json({ cards: [card], seq: 1 });
  });
  const { now } = await mountBoard();
  expect(await now().restoreSnapshot("abc1234")).toBeTruthy();
  expect(now().present().cards.map((c) => c.id)).toEqual(["a"]);
});

it("lets a constrained auto card grow when the card below moves away and restores clearance on undo", async () => {
  const server = fakeServer();
  const { now } = await mountBoard();
  const above: Card = { id: "a", title: "a", kind: "html", rev: 1, order: 0, frame: { x: 0, y: 0, w: 640, h: 400, heightMode: "auto" } };
  const below: Card = { ...above, id: "b", order: 1, frame: { ...above.frame, y: 520 } };
  const frames = () => now().present().cards.map((card) => card.frame);
  flushSync(() => now().commitBoard({ ...now().present(), cards: [above, below] }));
  flushSync(() => now().applyAutoFitHeight("a", 932));
  expect(frames()).toEqual([{ ...above.frame, h: 476 }, below.frame]);
  const moved = { ...below, frame: { ...below.frame, x: 680 } };
  flushSync(() => now().commitBoard({ ...now().present(), cards: [now().present().cards[0]!, moved] }));
  await vi.waitFor(() => expect(frames()).toEqual([{ ...above.frame, h: 932 }, moved.frame]));
  flushSync(() => now().undo());
  expect(frames()).toEqual([{ ...above.frame, h: 476 }, below.frame]);
  window.dispatchEvent(new Event("pagehide"));
  await now().client.cardWritesSettled();
  expect(server.sent.map((r) => r.body)).not.toContainEqual({ h: 932, reason: "autofit" });
});

it("sends a move that waits for an earlier one when the page closes", async () => {
  const server = fakeServer();
  const { now } = await mountBoard();
  const at = (x: number): Card => ({ id: "a", title: "a", kind: "md", rev: 1, order: 0, frame: { x, y: 0, w: 560, h: 400 } });
  for (const x of [0, 10, 20]) flushSync(() => now().commitBoard({ ...now().present(), cards: [at(x)] }));
  expect(server.routes()).toEqual(["PATCH /v1/cards/a/frame"]);
  window.dispatchEvent(new Event("pagehide"));
  expect(server.sent.at(-1)?.body).toMatchObject({ x: 20 });
  await now().client.cardWritesSettled();
});

it("keeps space for a deleted neighbor until its undo window closes", async () => {
  fakeServer();
  const { now } = await mountBoard();
  const above: Card = { id: "a", title: "a", kind: "md", rev: 1, order: 0, frame: { x: 0, y: 0, w: 560, h: 400, heightMode: "auto" } };
  const below: Card = { ...above, id: "b", order: 1, frame: { ...above.frame, y: 420 } };
  flushSync(() => now().commitBoard({ ...now().present(), cards: [above, below] }));
  flushSync(() => now().deleteCardsLater(now().present(), new Set(["b"])));
  flushSync(() => now().applyAutoFitHeight("a", 700));
  flushSync(() => now().restoreCards());
  expect(now().present().cards).toEqual([above, below]);
  flushSync(() => now().deleteCardsLater(now().present(), new Set(["b"])));
  expect(now().present().cards).toEqual([above]);
  flushSync(() => now().flushCardDeletes());
  expect(now().present().cards[0]?.frame.h).toBe(700);
});

describe("per-note Send on a note the server does not hold yet", () => {
  it("does not submit a discarded note when its save finishes", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const release = server.hold("POST /v1/marks");
    addNote(board.now(), note("local-a", "never mind"));
    const sending = board.now().submitFeedback({ markIds: ["local-a"] });
    flushSync(() => board.now().commitBoard({ ...board.now().present(), marks: [] }));
    release();

    expect(await sending).toMatchObject({ count: 0 });
    expect(server.routes()).not.toContain("POST /v1/feedback/submit");
  });

  it("sends nothing at all for an empty unsaved note, never the whole board", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    addNote(board.now(), note("local-other", "an unsent draft elsewhere on the board"));
    addNote(board.now(), note("local-empty", ""));

    const result = await board.now().submitFeedback({ markIds: ["local-empty"] });

    expect(result).toMatchObject({ count: 0, markIds: [] });
    expect(server.routes()).not.toContain("POST /v1/feedback/submit");
  });

  it("saves a note that has text first, then sends that one mark by its server id", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    addNote(board.now(), note("local-a", "tighten the hero"));

    const result = await board.now().submitFeedback({ markIds: ["local-a"] });

    expect(server.routes()).toEqual(["POST /v1/marks", "POST /v1/feedback/submit"]);
    expect(server.sent.at(-1)?.body).toEqual({ markIds: ["m1"] });
    expect(result).toMatchObject({ count: 1, markIds: ["m1"] });
    const sentMark = board.now().present().marks.find((m) => m.id === "m1");
    expect(sentMark).toMatchObject({ clientKey: "local-a", submittedAt: "2026-12-09T10:00:00.000Z" });
    await vi.waitFor(() => expect(board.now().sentTexts.get("m1")).toBe("tighten the hero"));
  });

  it("sends the text still being typed, not the last committed text", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    addNote(board.now(), note("local-a", ""));
    board.now().syncNote("local-a", "typed but not blurred");

    await board.now().submitFeedback({ markIds: ["local-a"] });

    expect(server.sent.find((r) => r.path === "/v1/marks")?.body).toMatchObject({ text: "typed but not blurred" });
    expect(server.sent.at(-1)?.body).toEqual({ markIds: ["m1"] });
  });
});

describe("batch Send to agent", () => {
  it("shows a card an agent wrote just before, even when the reply arrives first", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    const eventArrives = server.addsCard("b");
    expect(await now().submitFeedback()).toBeTruthy();
    eventArrives();
    await settle();
    expect(now().present().cards.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("keeps edits made while the submit response is pending distinct from the text sent", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const release = server.hold("POST /v1/feedback/submit");
    addNote(board.now(), note("m1", "first"));
    const sending = board.now().submitFeedback();
    await vi.waitFor(() => expect(server.routes()).toContain("POST /v1/feedback/submit"));
    board.now().syncNote("m1", "later edit");
    release();
    await sending;
    await vi.waitFor(() => expect(board.now().sentTexts.get("m1")).toBe("first"));
  });

  it("waits for a note POST that is still in flight before it submits", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const release = server.hold("POST /v1/marks");
    addNote(board.now(), note("local-a", "freshly written"));
    board.now().persistNoteNow("local-a");

    const submitting = board.now().submitFeedback();
    await settle();
    expect(server.routes()).toEqual(["POST /v1/marks"]);

    release();
    await submitting;
    expect(server.routes()).toEqual(["POST /v1/marks", "POST /v1/feedback/submit"]);
    expect(server.sent.at(-1)?.body).toEqual({});
  });

  it("saves the canvas, then the note pinned to a new shape, then submits", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const release = server.hold("PUT /v1/board/canvas");
    addNote(board.now(), note("local-a", "about this box", { targetRef: { kind: "shape", id: SHAPE.id } }), [SHAPE]);

    const submitting = board.now().submitFeedback();
    await settle();
    expect(server.routes()).toEqual(["PUT /v1/board/canvas"]);

    release();
    await submitting;
    expect(server.routes()).toEqual(["PUT /v1/board/canvas", "POST /v1/marks", "POST /v1/feedback/submit"]);
    expect(server.sent.find((r) => r.path === "/v1/marks")?.body).toMatchObject({ target: { ref: { kind: "shape", id: SHAPE.id } } });
  });

  it("follows a POST with the text typed while it was in flight before it submits", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const release = server.hold("POST /v1/marks");
    addNote(board.now(), note("local-a", "first"));
    board.now().persistNoteNow("local-a");
    board.now().syncNote("local-a", "first, then more");

    const submitting = board.now().submitFeedback();
    release();
    await submitting;

    expect(server.routes()).toEqual(["POST /v1/marks", "PATCH /v1/marks/:id", "POST /v1/feedback/submit"]);
    expect(server.sent.find((r) => r.method === "PATCH")?.body).toMatchObject({ text: "first, then more" });
  });
});

describe("a note discarded while its POST is in flight", () => {
  it("is resolved on the server instead of coming back on the next refresh", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const release = server.hold("POST /v1/marks");
    addNote(board.now(), note("local-a", "never mind"));
    board.now().persistNoteNow("local-a");
    const present = board.now().present();
    flushSync(() => board.now().commitBoard({ ...present, marks: [] }));

    release();
    await vi.waitFor(() => expect(server.routes()).toContain("POST /v1/marks/:id"));
    expect(board.now().present().marks).toEqual([]);
  });
});

describe("a note whose first save is never answered", () => {
  it("stays one note when saved again, with the newest text", async () => {
    const server = fakeServer();
    const { now } = await mountBoard();
    addNote(now(), note("local-a", "first"));
    server.lost.add("POST /v1/marks");
    now().persistNoteNow("local-a");
    await settle();
    now().syncNote("local-a", "second");
    expect(await now().submitFeedback()).toBeTruthy();
    expect(server.marks.size).toBe(1);
    expect(server.sent.findLast((r) => r.path === "/v1/marks/:id")?.body).toMatchObject({ text: "second" });
  });

  it.each([
    ["removed", []],
    ["resolved", [{ ...note("local-a", "never mind"), status: "resolved" as const }]],
  ])("is resolved on the server once the connection is back if it was %s meanwhile", async (_how, marks) => {
    let reconnect = (): void => undefined;
    vi.stubGlobal("EventSource", class {
      onopen: (() => void) | null = null;
      constructor() {
        reconnect = () => this.onopen?.();
      }
      addEventListener(): void {}
      close(): void {}
    });
    const server = fakeServer();
    const { now } = await mountBoard();
    reconnect();
    addNote(now(), note("local-a", "never mind"));
    server.lost.add("POST /v1/marks");
    now().persistNoteNow("local-a");
    await settle();
    flushSync(() => now().commitBoard({ ...now().present(), marks }));
    reconnect();
    await vi.waitFor(() => expect(server.routes()).toContain("POST /v1/marks/:id"));
    expect(server.marks.size).toBe(1);
  });
});

describe("ordering and failure of writes before handoff", () => {
  it.each([
    { id: "m1", badge: "open", fields: {} },
    { id: "m7", badge: "addressed", fields: { submittedAt: "2026-12-08T10:00:00Z", seenBy: { "agent@dev": "addressed" } } },
  ])("retries a rejected edit before sending a note with the $badge badge", async ({ id, badge, fields }) => {
    const server = fakeServer([{ id, text: "old", status: "open", ...fields }]);
    const { now } = await mountBoard();
    const scope = { markIds: [id] };
    now().syncNote(id, "new text");
    server.rejected.add("PATCH /v1/marks/:id");
    expect(await now().submitFeedback(scope)).toBeNull();
    expect(server.routes()).toEqual(["PATCH /v1/marks/:id"]);
    expect(now().sentTexts.has(id)).toBe(false);

    server.rejected.clear();
    expect(await now().submitFeedback(scope)).toMatchObject({ count: 1, markIds: [id] });
    expect(server.routes()).toEqual(["PATCH /v1/marks/:id", "PATCH /v1/marks/:id", "POST /v1/feedback/submit"]);
    expect(server.sent.at(-2)?.body).toMatchObject({ text: "new text" });
    expect(server.sent.at(-1)?.body).toEqual(scope);
    expect(now().present().marks[0]?.status).toBe(badge);
    await vi.waitFor(() => expect(now().sentTexts.get(id)).toBe("new text"));
  });

  it("stops a batch when creation failed and sends nothing until retry", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    addNote(board.now(), note("local-a", "save first"));
    server.rejected.add("POST /v1/marks");
    expect(await board.now().submitFeedback()).toBeNull();
    expect(server.routes()).toEqual(["POST /v1/marks"]);
    server.rejected.clear();
    expect(await board.now().submitFeedback()).toMatchObject({ count: 1 });
  });

  it("saves pinned notes only after a rejected canvas write is retried", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    addNote(board.now(), note("local-a", "shape", { targetRef: { kind: "shape", id: SHAPE.id } }), [SHAPE]);
    server.rejected.add("PUT /v1/board/canvas");
    expect(await board.now().submitFeedback()).toBeNull();
    expect(server.routes()).toEqual(["PUT /v1/board/canvas"]);
    server.rejected.clear();
    expect(await board.now().submitFeedback()).toMatchObject({ count: 1 });
    expect(server.routes().slice(1)).toEqual(["PUT /v1/board/canvas", "POST /v1/marks", "POST /v1/feedback/submit"]);
  });

  it("serializes two edits to the same note before Send", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const release = server.hold("PATCH /v1/marks/:id");
    addNote(board.now(), note("m1", "old"));
    board.now().syncNote("m1", "first");
    await vi.waitFor(() => expect(server.routes()).toContain("PATCH /v1/marks/:id"));
    board.now().syncNote("m1", "second");
    const sending = board.now().submitFeedback({ markIds: ["m1"] });
    await settle();
    expect(server.routes()).toEqual(["PATCH /v1/marks/:id"]);
    release();
    await sending;
    expect(server.routes()).toEqual(["PATCH /v1/marks/:id", "PATCH /v1/marks/:id", "POST /v1/feedback/submit"]);
    expect(server.sent.at(-2)?.body).toMatchObject({ text: "second" });
  });

  it("keeps restore behind delayed notes, card deletes and auto-fit writes", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    const releaseNote = server.hold("PATCH /v1/marks/:id");
    const releaseHeight = server.hold("PATCH /v1/cards/fit/frame");
    const releaseDelete = server.hold("DELETE /v1/cards/old");
    addNote(board.now(), note("m1", "old"));
    board.now().syncNote("m1", "editing");
    void board.now().client.patchAutoFitHeight("fit", 450);
    void board.now().client.deleteCard("old");
    const restoring = board.now().restoreSnapshot("old-sha");
    await settle();
    expect(server.routes()).not.toContain("POST /v1/board/restore");
    releaseNote();
    releaseHeight();
    await settle();
    expect(server.routes()).not.toContain("POST /v1/board/restore");
    releaseDelete();
    await restoring;
    expect(server.routes().at(-1)).toBe("POST /v1/board/restore");
  });

  it("loads sent texts once on mount", async () => {
    const getItem = vi.fn((_key: string) => null);
    vi.stubGlobal("localStorage", { getItem });
    fakeServer();
    await mountBoard();
    expect(getItem.mock.calls.filter(([key]) => key === "desk.sent.main")).toHaveLength(1);
  });
});

describe("live updates with deep undo history and active draft", () => {
  it("preserves local undo across deep history after SSE card writes, remote deletes, bound arrows, orphan notes, and draft updates", async () => {
    let seq = 1;
    let emit = (_ev: { seq: number; type: string; data: Record<string, unknown> }): void => undefined;
    const cardA = { id: "a", title: "Card A", kind: "html", rev: 1, frame: { x: 0, y: 0, w: 200, h: 100, zIndex: 0 } };
    const cardB = { id: "b", title: "Card B", kind: "html", rev: 1, frame: { x: 400, y: 0, w: 200, h: 100, zIndex: 1 } };
    const boundArrow: InkShape = {
      id: "arr-1",
      seed: 1,
      kind: "arrow",
      x1: 200,
      y1: 50,
      x2: 400,
      y2: 50,
      startBinding: { targetKind: "card", targetId: "a", anchor: "e" },
      endBinding: { targetKind: "card", targetId: "b", anchor: "w" },
    };
    const pinnedMark = {
      id: "m1",
      label: "#m1",
      cardId: "b",
      status: "open",
      text: "Check B",
      target: { cardId: "b", x: 400, y: 0, w: 200, h: 100 },
      anchor: { x: 620, y: 10 },
    };
    let serverCards = [cardA, cardB];
    let serverInk: InkShape[] = [boundArrow];
    vi.stubGlobal("EventSource", class {
      onmessage: ((message: { type: string; data: string; lastEventId: string }) => void) | null = null;
      constructor() {
        emit = (ev) => this.onmessage?.({ type: ev.type, data: JSON.stringify(ev), lastEventId: String(ev.seq) });
      }
      addEventListener(): void {}
      close(): void {}
    });
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return Response.json({ seq: ++seq });
      if (init?.method === "PUT") return Response.json({ seq: ++seq });
      return Response.json({ seq, cards: serverCards, ink: serverInk, frames: [], marks: [pinnedMark], edges: [] });
    });

    const { now } = await mountBoard();
    for (let i = 1; i <= 40; i++) {
      const p = now().present();
      flushSync(() =>
        now().commitBoard({
          ...p,
          cards: p.cards.map((c) => (c.id === "a" ? { ...c, frame: { ...c.frame, x: i * 10 } } : c)),
        }),
      );
    }
    expect(now().present().cards[0]?.frame.x).toBe(400);
    expect(now().present().ink[0]).toMatchObject({ x1: 600, y1: 50 });

    const dragDraft: Board = {
      ...now().present(),
      cards: now().present().cards.map((c) => (c.id === "a" ? { ...c, frame: { ...c.frame, x: 999 } } : c)),
    };
    now().draggingRef.current = new Set(["a"]);
    flushSync(() => now().setDraft(dragDraft));

    seq += 1;
    flushSync(() =>
      emit({
        seq,
        type: "card.written",
        data: { card: { id: "a", title: "Card A v2", rev: 2 } },
      }),
    );
    expect(now().present().cards[0]).toMatchObject({ rev: 2, title: "Card A v2" });
    expect(now().present().cards[0]?.frame.x).toBe(400);
    expect(now().draft()?.cards[0]).toMatchObject({ rev: 2, title: "Card A v2", frame: { x: 999 } });
    now().draggingRef.current = new Set();
    flushSync(() => now().setDraft(null));

    flushSync(() => emit({ seq: ++seq, type: "card.placed", data: { cardId: "b", frame: { ...cardB.frame, x: 700 } } }));
    expect(now().present().ink[0]).toMatchObject({ x2: 700 });
    seq += 1;
    serverCards = [cardA];
    flushSync(() => emit({ seq, type: "card.deleted", data: { cardId: "b" } }));
    expect(now().present().cards.map((c) => c.id)).toEqual(["a"]);
    expect(now().present().marks[0]).toMatchObject({ id: "m1", cardId: null, note: { dx: 920, dy: 10 } });
    expect(now().present().ink[0]).not.toHaveProperty("endBinding");
    expect(now().present().ink[0]).toMatchObject({ startBinding: { targetKind: "card", targetId: "a", anchor: "e" } });

    for (let i = 0; i < 5; i++) flushSync(() => now().undo());
    expect(now().present().cards.map((c) => c.id)).toEqual(["a"]);
    expect(now().present().cards[0]).toMatchObject({ rev: 2, title: "Card A v2", frame: { x: 350 } });
    expect(now().present().marks[0]).toMatchObject({ id: "m1", cardId: null, note: { dx: 920, dy: 10 } });
    expect(now().present().ink[0]).toMatchObject({ x1: 550, y1: 50, x2: 700 });
    expect(now().present().ink[0]).not.toHaveProperty("endBinding");

    for (let i = 0; i < 5; i++) flushSync(() => now().redo());
    expect(now().present().cards[0]).toMatchObject({ rev: 2, title: "Card A v2", frame: { x: 400 } });
    expect(now().present().ink[0]).toMatchObject({ x1: 600, y1: 50 });
  });
});

describe("refreshing from the server", () => {
  const card = (id: string): Card => ({ id, title: id, kind: "html", rev: 1, order: 0, frame: { x: 0, y: 0, w: 480, h: 380 } });

  it("ignores a failed read and hands a live read's palette to the page", async () => {
    let reply: () => Response = () => Response.json({ cards: [card("a")], seq: 1 });
    vi.stubGlobal("fetch", async () => reply());
    const onPaletteChange = vi.fn();
    let latest: BoardState | null = null;
    function Harness(): null {
      latest = useBoardState("main", () => undefined, undefined, undefined, undefined, onPaletteChange);
      return null;
    }
    root = createRoot(document.createElement("div"));
    flushSync(() => root?.render(createElement(Harness)));
    const now = (): BoardState => latest!;
    await vi.waitFor(() => expect(now().present().cards.map((c) => c.id)).toEqual(["a"]));
    reply = () => {
      throw new TypeError("offline");
    };
    await now().refresh();
    expect(now().present().cards.map((c) => c.id)).toEqual(["a"]);
    expect(onPaletteChange).not.toHaveBeenCalled();
    reply = () => Response.json({ cards: [card("a"), card("b")], seq: 2, palette: "peach" });
    await now().refresh();
    await settle();
    expect(now().present().cards.map((c) => c.id)).toEqual(["a", "b"]);
    expect(onPaletteChange).toHaveBeenCalledWith("peach");
    expect(now().palette).toBe("peach");
  });

  it("drops a card deleted elsewhere from undo history too", async () => {
    let cards = [card("a"), card("b")];
    vi.stubGlobal("fetch", async () => Response.json({ cards, seq: 1 }));
    const { now } = await mountBoard();
    flushSync(() => now().commitBoard({ ...now().present(), ink: [SHAPE] }));
    cards = [card("a")];
    await now().refresh();
    expect(now().present().cards.map((c) => c.id)).toEqual(["a"]);
    flushSync(() => now().undo());
    expect(now().present().ink).toEqual([]);
    expect(now().present().cards.map((c) => c.id)).toEqual(["a"]);
  });

  it("never shows a read that a newer event overtook, and reads again", async () => {
    const server = liveServer("a", "b");
    const serve = globalThis.fetch;
    const reads: string[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (!init?.method) reads.push(url);
      return serve(url, init);
    });
    const seen: string[][] = [];
    function Harness(): null {
      const state = useBoardState("main", () => undefined);
      seen.push(state.board.cards.map((c) => c.id));
      return null;
    }
    root = createRoot(document.createElement("div"));
    flushSync(() => root?.render(createElement(Harness)));
    await vi.waitFor(() => expect(seen.at(-1)).toEqual(["a", "b"]));
    const answer = server.slowRead();
    await settle();
    server.deleted("a");
    await settle();
    const from = seen.length;
    const readsBefore = reads.length;
    answer();
    await settle();
    expect(seen.slice(from).every((ids) => !ids.includes("a"))).toBe(true);
    expect(reads.slice(readsBefore)).toEqual(["/v1/board"]);
  });

  it("restarts an agent write's glow when the read showing it lands", async () => {
    const server = liveServer("a");
    const { now } = await mountBoard();
    await settle();
    const glows = vi.spyOn(globalThis, "setTimeout");
    const glowTimers = () => glows.mock.calls.filter(([, ms]) => ms === 3200).length;
    try {
      const answer = server.slowRead();
      await vi.waitFor(() => expect(now().agentWrites.has("other")).toBe(true));
      expect(glowTimers()).toBe(1);
      answer();
      await vi.waitFor(() => expect(glowTimers()).toBe(2));
      await settle();
      expect(glowTimers()).toBe(2);
    } finally {
      glows.mockRestore();
    }
  });
});
