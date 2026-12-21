// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savedCanvas } from "./testCanvas";
import type { Board, Card, InkShape, Mark } from "./types";
import { useBoardState } from "./useBoardState";

type BoardState = ReturnType<typeof useBoardState>;

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const SHAPE: InkShape = { id: "ink-box", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 120, y2: 80 };

/** A stand-in Draugh server: records every request in order and lets a test hold one route's reply. */
function fakeServer() {
  const sent: Sent[] = [];
  const rejected = new Set<string>();
  const lost = new Set<string>();
  const held = new Map<string, Promise<void>>();
  const marks = new Map<string, object>();
  const reply = (route: string, body: Record<string, unknown>, key: string): unknown => {
    if (route === "GET /v1/board") return { cards: [], marks: [], ink: [], frames: [], seq: 1 };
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
    /** Routes whose next write is saved but never answered. */
    lost,
    marks,
    routes: (): string[] => sent.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`),
    /** Holds every reply on `route` until the returned function is called. */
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

/** A live server. `slowRead` starts a Board read whose snapshot is taken now and answered by the returned function. */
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
    /** Canvas saves from now on wait: `lands` saves one, `answers` replies to it. */
    holdSaves: () => {
      holdSaves = true;
      return saves;
    },
    echo: (id: string) => emit("card.placed", id),
    /** An agent adds a card now; its event arrives when the returned function is called. */
    addsCard(id: string): () => void {
      const written = ++seq;
      cards = [...cards, { ...cards[0]!, id }];
      return () => emit("card.written", id, written);
    },
  };
}

let root: Root | null = null;

async function mountBoard(): Promise<{ readonly now: () => BoardState }> {
  let latest: BoardState | null = null;
  function Harness(): null {
    latest = useBoardState("main", () => undefined);
    return null;
  }
  root = createRoot(document.createElement("div"));
  flushSync(() => root?.render(createElement(Harness)));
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

afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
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

it("keeps the placeholder of a post being fetched through a Board refresh", async () => {
  liveServer("a");
  const { now } = await mountBoard();
  const x = { url: "https://x.com/a/status/1", author: { name: "a", handle: "a" }, text: "", mediaUrls: [] };
  const post = (id: string, pending: boolean): Card => ({ id, title: "x.com/a", kind: "x-post", rev: 0, order: 0, frame: { x: 600, y: 0, w: 400, h: 300 }, x: { ...x, pending } });
  flushSync(() => now().addTransientCard(post("x-pending-fetching", true)));
  flushSync(() => now().addTransientCard(post("x-pending-offline", false)));
  flushSync(() => now().addTransientCard(post("x-1", true)));
  await now().refresh();
  expect(now().present().cards.map((c) => c.id)).toEqual(["a", "x-pending-fetching"]);
  flushSync(() => now().deleteCards(new Set(["x-pending-fetching"])));
  await now().refresh();
  expect(now().present().cards.map((c) => c.id)).toEqual(["a"]);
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
  it("retains a rejected edit and retries it before recording the note as sent", async () => {
    const server = fakeServer();
    const board = await mountBoard();
    addNote(board.now(), note("m1", "old"));
    board.now().syncNote("m1", "new text");
    server.rejected.add("PATCH /v1/marks/:id");
    const scope = { markIds: ["m1"] };
    expect(await board.now().submitFeedback(scope)).toBeNull();
    expect(server.routes()).toEqual(["PATCH /v1/marks/:id"]);
    expect(board.now().sentTexts.has("m1")).toBe(false);
    server.rejected.clear();
    expect(await board.now().submitFeedback(scope)).toMatchObject({ count: 1 });
    expect(server.sent.at(-2)?.body).toMatchObject({ text: "new text" });
    await vi.waitFor(() => expect(board.now().sentTexts.get("m1")).toBe("new text"));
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
