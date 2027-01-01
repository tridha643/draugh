// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { Card } from "../../types";
import { DeskClient } from "./deskClient";
import { readLayout } from "./layoutRecord";
import { resolveLayout } from "./layoutRecovery";

const frame = { x: 80, y: 50, w: 480, h: 300, heightMode: "fixed" } as const;
const card: Card = { id: "hero", title: "private", srcdoc: "secret", url: "/s/hero?rt=token", order: 0, kind: "html", rev: 2, frame };
const empty = { ink: [], frames: [] };
const owner = "ann@desk";

function clientFor(instance = owner, board = "main", base = "") {
  const client = new DeskClient(base, board);
  client.online = true;
  client.layout.open(base, board, instance, 8);
  return client;
}

function recordOf(client: DeskClient) {
  const record = client.layout.snapshot();
  if (!record || typeof record === "string") throw new Error("Expected recovery");
  return record;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it("journals only manual frame fields and pending canvas changes for this owner, server, Board and tab", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 400 }));
  vi.stubGlobal("fetch", fetch);
  const source = clientFor();
  await source.patchFrame(card, 3);
  await source.patchAutoFitHeight("different", 80);
  await source.patchIncomingEdges("other", []);
  await source.setPalette("night");
  const old = { name: "unchanged", id: "old", ...frame };
  const fresh = { name: "new", id: "fresh", ...frame };
  source.layout.canvas({ ...empty, frames: [old] }, { ...empty, frames: [old, fresh] }, new Set());
  const reloaded = clientFor();
  const { raw } = recordOf(reloaded);
  expect(JSON.parse(raw)).toEqual({
    seq: 8,
    cards: [["hero", { frame, zIndex: 3 }]],
    canvas: { upsertShapes: [], upsertFrames: [fresh], deleteShapeIds: [], deleteFrameIds: [] },
  });
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(localStorage.length).toBe(0);
  for (const other of [clientFor("bob@desk"), clientFor(owner, "other"), clientFor(owner, "main", "/other"), clientFor("")]) {
    expect(other.layout.snapshot()).toBeNull();
  }
  vi.stubGlobal("sessionStorage", new window.Storage());
  expect(clientFor().layout.snapshot()).toBeNull();
});

it("keeps a newer pending move through an older acknowledgement, then drops only the acknowledged fields", async () => {
  const requests: ((reply: Response) => void)[] = [];
  let arrived = Promise.withResolvers<void>();
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => {
    requests.push(resolve);
    arrived.resolve();
  }));
  const client = clientFor();
  const first = client.patchFrame(card, 1);
  const second = client.patchFrame({ ...card, frame: { ...frame, x: 99 } }, 2);
  const last = client.patchFrame(card, 3, false);
  arrived = Promise.withResolvers<void>();
  requests[0]!(Response.json({ seq: 9 }));
  await first;
  expect(readLayout(recordOf(clientFor()).raw)).toMatchObject({ seq: 9, cards: [["hero", { frame: { x: 99 }, zIndex: 3 }]] });
  await arrived.promise;
  expect(requests).toHaveLength(2);
  arrived = Promise.withResolvers<void>();
  requests[1]!(Response.json({ seq: 10 }));
  await second;
  expect(readLayout(recordOf(clientFor()).raw)?.cards).toEqual([["hero", { zIndex: 3 }]]);
  await arrived.promise;
  expect(requests).toHaveLength(3);
  requests[2]!(Response.json({ seq: 11 }));
  await last;
  expect(sessionStorage.length).toBe(0);
});

it("resumes after a partial retry and never queues an unguarded write on failure", async () => {
  const source = clientFor(owner, "demo");
  source.layout.frame("hero", 1, frame, Promise.resolve(null));
  source.layout.canvas({ ...empty, frames: [{ id: "f", name: "gone", ...frame }] }, empty, new Set());
  const client = clientFor(owner, "demo");
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ seq: 9 }))
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(Response.json({ seq: 10 }));
  vi.stubGlobal("fetch", fetch);
  expect(await resolveLayout(client, recordOf(client), "retry")).toBe(false);
  await client.replay();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(readLayout(recordOf(client).raw)).toMatchObject({ seq: 9, cards: [], canvas: { deleteFrameIds: ["f"] } });
  expect(await resolveLayout(client, recordOf(client), "retry")).toBe(true);
  expect(fetch.mock.calls.map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body)).layoutGuard])).toEqual([
    ["/v1/cards/hero/frame?board=demo", "PATCH", { instance: owner, seq: 8 }],
    ["/v1/board/canvas?board=demo", "PUT", { instance: owner, seq: 9 }],
    ["/v1/board/canvas?board=demo", "PUT", { instance: owner, seq: 9 }],
  ]);
  expect(client.layout.snapshot()).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

it("preserves refused, malformed and replaced records until explicitly discarded", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  clientFor().layout.frame("hero", 0, frame, Promise.resolve(null));
  const client = clientFor();
  const record = recordOf(client);
  expect(await resolveLayout(client, record, "retry")).toBe(false);
  expect(recordOf(client).raw).toBe(record.raw);
  sessionStorage.setItem(record.key, "{");
  expect(await resolveLayout(client, recordOf(client), "discard")).toBe(false);
  expect(await resolveLayout(client, recordOf(client), "retry")).toBe(false);
  expect(recordOf(client).raw).toBe("{");
  expect(await resolveLayout(client, recordOf(client), "discard")).toBe(true);
  expect(sessionStorage.length).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("hides the previous account’s record on an identity change and refuses its stale controls", async () => {
  clientFor().layout.frame("hero", 0, frame, Promise.resolve(null));
  const client = clientFor();
  const record = recordOf(client);
  vi.stubGlobal("fetch", async () => Response.json({ seq: 8 }, { headers: { "X-Draugh-Layout-Owner": "bob@desk" } }));
  expect(await client.loadBoard()).toMatchObject({ live: true, readonly: true });
  client.layout.findRecovery();
  expect(client.layout.snapshot()).toBe("account-changed");
  expect(await client.patchFrame(card, 4)).toBeNull();
  expect(sessionStorage.length).toBe(1);
  expect(await resolveLayout(client, record, "discard")).toBe(false);
  expect(sessionStorage.getItem(record.key)).toBe(record.raw);
});

it("saves normally and warns while pending when session storage is blocked", async () => {
  vi.stubGlobal("sessionStorage", { get length() { throw new Error("blocked"); } });
  vi.stubGlobal("fetch", async () => Response.json({ seq: 9 }));
  const client = clientFor();
  const saved = client.patchFrame(card, 2);
  expect(client.layout.snapshot()).toBe("unavailable");
  expect(await saved).toEqual({ seq: 9 });
  expect(client.layout.snapshot()).toBeNull();
});

it("recognizes a landed keepalive after reload, including a fixed height and a stacking-only edit", async () => {
  const source = clientFor();
  source.layout.frame("hero", 13, { x: 80, y: 50, w: 480, h: 300 }, Promise.resolve(null));
  source.layout.frame("second", 17, undefined, Promise.resolve(null));
  const snapshot = {
    seq: 10,
    cards: [{ id: "hero", frame: { ...frame, zIndex: 13 } }, { id: "second", frame: { ...frame, zIndex: 17 } }],
  };
  const headers = { "X-Draugh-Layout-Owner": owner };
  vi.stubGlobal("fetch", async () => Response.json(snapshot, { headers }));
  const client = new DeskClient();
  expect((await client.loadBoard()).live).toBe(true);
  expect(client.layout.snapshot()).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

it("keeps the entire layout until a later Board read confirms every field, deletion and order", async () => {
  const before = { name: "before", id: "before", ...frame };
  const after = { name: "after", id: "after", ...frame };
  const kept = { name: "kept", id: "kept", ...frame };
  const shape = { id: "draw", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 } as const;
  const gone = { ...shape, id: "gone" };
  const source = clientFor();
  source.layout.frame("hero", 0, frame, Promise.resolve(null));
  source.layout.canvas({ frames: [kept, before], ink: [gone] }, { frames: [after, kept], ink: [shape] }, new Set());
  const saved = { ...frame, zIndex: 0 };
  const landed = { seq: 10, cards: [{ id: "hero", frame: saved }], frames: [after, kept], ink: [shape] };
  const client = new DeskClient();
  const read = async (payload: object) => {
    vi.stubGlobal("fetch", async () => Response.json(payload, { headers: { "X-Draugh-Layout-Owner": owner } }));
    expect((await client.loadBoard()).live).toBe(true);
  };
  for (const partial of [
    { seq: 8 }, { cards: [] },
    ...[{ x: 1 }, { y: 1 }, { w: 2 }, { h: 2 }, { heightMode: "auto" }, { zIndex: 25 }]
      .map((patch) => ({ cards: [{ id: "hero", frame: { ...saved, ...patch } }] })),
    { ink: [{ ...shape, seed: 2 }] }, { frames: [{ ...after, name: "old" }, kept] },
    { frames: [kept, after] }, { frames: [after, kept, before] }, { ink: [shape, gone] },
  ]) {
    await read({ ...landed, ...partial });
    expect(recordOf(client).raw).toBe(sessionStorage.getItem(sessionStorage.key(0)!));
  }
  await read(landed);
  expect(client.layout.snapshot()).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

it("does not erase a replacement when a read confirms the previous record", async () => {
  clientFor().layout.frame("hero", 0, frame, Promise.resolve(null));
  const client = clientFor();
  const { key } = recordOf(client);
  sessionStorage.setItem(key, "{");
  vi.stubGlobal("fetch", async () => Response.json(
    { seq: 9, cards: [{ id: "hero", frame: { ...frame, zIndex: 0 } }] },
    { headers: { "X-Draugh-Layout-Owner": owner } },
  ));
  await client.loadBoard();
  expect(recordOf(client).raw).toBe("{");
  expect(sessionStorage.getItem(key)).toBe("{");
});

it("leaves an interrupted retry with the original owner when access changes mid-request", async () => {
  const source = clientFor();
  source.layout.frame("first", 1, frame, Promise.resolve(null));
  source.layout.frame("second", 2, frame, Promise.resolve(null));
  const client = clientFor();
  const record = recordOf(client);
  let answer!: (response: Response) => void;
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }))
    .mockResolvedValueOnce(Response.json({ seq: 9, readonly: true }));
  vi.stubGlobal("fetch", fetch);
  const retry = resolveLayout(client, record, "retry");
  expect(await client.loadBoard()).toMatchObject({ live: true, readonly: true });
  answer(Response.json({ seq: 9 }));
  expect(await retry).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(client.layout.snapshot()).toBeNull();
  expect(sessionStorage.getItem(record.key)).toBe(record.raw);
});

it("confirms a pending canvas deletion only when both kinds of items are gone", async () => {
  const shape = { id: "draw", seed: 1, kind: "rect", x1: 0, y1: 0, x2: 9, y2: 9 } as const;
  const box = { id: "box", name: "old", ...frame };
  clientFor().layout.canvas({ ink: [shape], frames: [box] }, empty, new Set());
  const client = new DeskClient();
  for (const remaining of [{ ink: [shape] }, { frames: [box] }, {}]) {
    vi.stubGlobal("fetch", async () => Response.json({ seq: 9, ...empty, ...remaining },
      { headers: { "X-Draugh-Layout-Owner": owner } }));
    await client.loadBoard();
    expect(sessionStorage.length).toBe(Object.keys(remaining).length);
  }
  expect(client.layout.snapshot()).toBeNull();
});
