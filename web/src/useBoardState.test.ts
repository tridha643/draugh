// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkShape, Mark } from "./types";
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
  const held = new Map<string, Promise<void>>();
  let nextMark = 1;
  const reply = (route: string, body: Record<string, unknown>): unknown => {
    if (route === "GET /v1/board") return { cards: [], marks: [], ink: [], frames: [], seq: 1 };
    if (route === "POST /v1/marks") {
      const id = `m${nextMark++}`;
      return { id, label: `#${id}`, status: "open", text: body.text, target: body.target, anchor: body.anchor };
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
    return new Response(JSON.stringify(reply(`${method} ${path}`, body)), { status: 200 });
  });
  return {
    sent,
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

describe("per-note Send on a note the server does not hold yet", () => {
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
