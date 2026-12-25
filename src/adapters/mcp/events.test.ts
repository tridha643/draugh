import { Effect, Exit, Layer, Scope } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentCaller,
  bid,
  cid,
  humanCaller,
  iid,
  makeCard,
  makeEvent,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeBoardStore,
  makeFakeWorkspaceStore,
  makeMark,
  mid,
  pid,
  recordingFetch,
  runWorkspace,
} from "../../../test/fakes.ts";
import type { Caller, DeskEvent } from "../../domain/api.ts";
import { encodeMarkCursor } from "../../domain/projection.ts";
import { EVENT_CATALOG } from "../../domain/event-catalog.ts";
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError } from "../../ports/errors.ts";
import { EventBus } from "../../ports/events.ts";
import { open, sql, withTempBoard } from "../../../test/board-store.ts";
import { eventLog } from "../kyber/events.ts";
import { boardKey } from "../kyber/database.ts";
import { makeEventBus } from "../events/bus.ts";
import { outcomeOf } from "./events.ts";
import { handleMcpLineJson } from "./server.ts";
import type { JsonRpcResponse } from "./json-rpc.ts";
import type { ReviewTurn } from "../../domain/workspace.ts";

const NOW = Date.parse("2026-01-15T12:00:00.000Z");
const SECRET = `whsec_${Buffer.alloc(32, 1).toString("base64")}`;
const element = { selector: "h1.title", tag: "h1", textSnippet: "Old", outerHtmlSnippet: "<h1>Old</h1>" };

const hero = makeCard("hero", { title: "Hero", kind: "md" });
const mark = makeMark("m1", { seq: 3, target: { cardId: hero.id, x: 0, y: 0, w: 1, h: 1, element } });

afterEach(() => {
  vi.useRealTimers();
});

const scopes: Scope.Closeable[] = [];
afterEach(async () => {
  for (const scope of scopes.splice(0)) await Effect.runPromise(Scope.close(scope, Exit.void));
});

const harness = (bufferSize = 100, marks = [mark], log?: ReturnType<typeof eventLog>) => {
  const recorder = recordingFetch();
  const workspaceStore = makeFakeWorkspaceStore();
  const scope = Effect.runSync(Scope.make());
  scopes.push(scope);
  const bus = Effect.runSync(
    makeEventBus({
      bufferSize,
      fetchImpl: recorder.fetchImpl,
      ...(log ? { eventLog: log } : {}),
    }).pipe(Scope.provide(scope)),
  );
  const layer = Layer.mergeAll(
    makeFakeBoardStore({ cards: [hero], marks }).layer,
    makeFakeCapture().layer,
    Layer.succeed(EventBus, bus),
    makeFakeAuthStore().layer,
    workspaceStore.layer,
  );
  const { workspace } = runWorkspace(layer);
  const publish = (events: ReadonlyArray<DeskEvent>) =>
    Effect.runPromise(Effect.forEach(events, (event) => bus.publish(event), { discard: true }));
  return { workspace, workspaceStore, recorder, publish };
};

type Harness = ReturnType<typeof harness>;

const code = (res: JsonRpcResponse | null): number | undefined => res?.error?.code;

const field = (res: JsonRpcResponse | null, key: string): string =>
  String((res?.result as Record<string, unknown> | undefined)?.[key]);

const rpc = async (
  h: Harness,
  method: string,
  params: unknown,
  caller: Caller = agentCaller,
): Promise<JsonRpcResponse | null> => {
  const line = JSON.stringify({ jsonrpc: "2.0", id: 9, method, params });
  return JSON.parse((await handleMcpLineJson(line, h.workspace, caller)) ?? "null");
};

const humanMark = (seq: number, overrides: Partial<DeskEvent> = {}): DeskEvent =>
  makeEvent(seq, {
    type: "mark.created",
    instance: humanCaller.instance,
    authorKind: "human",
    markId: mark.id,
    cardId: hero.id,
    ...overrides,
  });

describe("adapters/mcp/events events/list", () => {
  it("advertises the catalog on both the object and pre-serialized paths", async () => {
    const h = harness();
    expect((await rpc(h, "events/list", {}))?.result).toEqual({ resultType: "complete", events: EVENT_CATALOG });
    const line = await handleMcpLineJson('{"jsonrpc":"2.0","id":2,"method":"events/list"}', h.workspace, agentCaller);
    expect(JSON.parse(line ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { resultType: "complete", events: EVENT_CATALOG },
    });
  });
});

describe("adapters/mcp/events events/poll", () => {
  it("starts from now on a null cursor", async () => {
    const h = harness();
    await h.publish([humanMark(1), humanMark(2)]);
    for (const params of [{ name: "draugh.mark.created" }, { name: "draugh.mark.created", cursor: null }]) {
      const result = (await rpc(h, "events/poll", params))?.result;
      expect(result).not.toHaveProperty("boardGeneration");
      expect(result).toEqual({
        resultType: "complete",
        events: [],
        cursor: "2",
        truncated: false,
        hasMore: false,
        nextPollMs: 5_000,
      });
    }
  });

  it("skips listMarks and snapshot when the poll batch is empty", async () => {
    const h = harness();
    await h.publish([makeEvent(1, { cardId: hero.id })]);
    const listMarks = vi.spyOn(h.workspace.main, "listMarks");
    const snapshot = vi.spyOn(h.workspace.main, "snapshot");
    expect((await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: null }))?.result).toMatchObject({
      events: [],
      cursor: "1",
    });
    expect((await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "0" }))?.result).toMatchObject({
      events: [],
      cursor: "1",
    });
    expect(listMarks).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    await h.publish([humanMark(2)]);
    expect((await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "1" }))?.result).toMatchObject({
      events: [{ eventId: "main:2" }],
    });
    expect(listMarks).toHaveBeenCalledTimes(1);
    expect(snapshot).toHaveBeenCalledTimes(1);
  });

  it("does not scan marks for events without any mark reference", async () => {
    const h = harness();
    await h.publish([makeEvent(1, { instance: humanCaller.instance, cardId: hero.id })]);
    const list = vi.spyOn(h.workspace.main, "listMarks");
    const written = await rpc(h, "events/poll", { name: "draugh.card.written", cursor: "0" });
    expect(written?.result).toMatchObject({ events: [{ eventId: "main:1" }] });
    expect(list).not.toHaveBeenCalled();
  });

  it("never polls an agent's own sticky-note edits or resolves", async () => {
    const h = harness();
    const note = { instance: iid("claude@mac"), authorKind: "agent" as const };
    await h.publish([
      humanMark(1, { type: "mark.updated", ...note }),
      humanMark(2, { type: "mark.resolved", ...note }),
      humanMark(3, { type: "mark.updated" }),
    ]);
    const updated = await rpc(h, "events/poll", { name: "draugh.mark.updated", cursor: "0" });
    expect(updated?.result).toMatchObject({ events: [{ eventId: "main:3" }], cursor: "3" });
    const resolved = await rpc(h, "events/poll", { name: "draugh.mark.resolved", cursor: "0" });
    expect(resolved?.result).toMatchObject({ events: [], cursor: "3" });
  });

  it("keeps human changes to agent notes in replay but sends only human marks to webhooks and polls", async () => {
    const h = harness();
    const board = h.workspace.main;
    const events = ["mark.created", "mark.updated", "mark.resolved"] as const;
    await board.registerWebhook({ url: "http://100.101.1.2/hook", events }, humanCaller);
    const note = await board.createMark({ text: "agent note", target: mark.target }, agentCaller);
    await board.updateMark(note.id, { text: "human edit" }, humanCaller);
    await board.resolveMark(note.id, humanCaller);
    const feedback = await board.createMark({ text: "human mark", target: mark.target }, humanCaller);
    await board.updateMark(feedback.id, { text: "revised" }, humanCaller);
    await board.resolveMark(feedback.id, humanCaller);
    await board.ackMark(mark.id, { status: "seen" }, agentCaller);

    const deliveries = await h.recorder.count(3);
    expect(deliveries.map(({ body }) => JSON.parse(body))).toMatchObject(
      events.map((type) => ({ type, markId: feedback.id })),
    );
    for (const type of events) {
      const result = await rpc(h, "events/poll", { name: `draugh.${type}`, cursor: "0" }, humanCaller);
      expect(result?.result).toMatchObject({ events: [{ data: { markId: feedback.id, type } }] });
    }
    const replay = await board.replayEvents(0, humanCaller);
    const human = { instance: humanCaller.instance, authorKind: "human" };
    const agent = { instance: agentCaller.instance, authorKind: "agent" };
    expect(replay.events).toMatchObject([
      { ...agent, type: "mark.created", markId: note.id, markAuthorKind: "agent" },
      { ...human, type: "mark.updated", markId: note.id, markAuthorKind: "agent" },
      { ...human, type: "mark.resolved", markId: note.id, markAuthorKind: "agent" },
      ...events.map((type) => ({ ...human, type, markId: feedback.id, markAuthorKind: "human" })),
      { ...agent, type: "mark.acked", markId: mark.id, markAuthorKind: "human" },
    ]);
  });

  it("skips legacy human edits of agent notes and preserves mark authorship in the event log", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const note = makeMark("m2", { authorKind: "agent", author: agentCaller.instance });
      const h = harness(100, [mark, note], eventLog(sql, dir));
      const type = "mark.updated";
      await h.publish([
        humanMark(1, { type, markId: note.id }),
        humanMark(2, { type, markId: mid("m3"), markAuthorKind: "agent" }),
        humanMark(3, { type }),
      ]);
      const poll = async (cursor: string) =>
        (await rpc(h, "events/poll", { name: "draugh.mark.updated", cursor, maxEvents: 1 }))?.result;
      expect(await poll("0")).toMatchObject({ events: [], cursor: "1", hasMore: true });
      expect(await poll("1")).toMatchObject({ events: [{ eventId: "main:3" }], cursor: "3", hasMore: false });
    }));

  it("filters legacy edits of agent notes beyond a page of tied marks", async () => {
    const marks = Array.from({ length: 50 }, (_, i) => makeMark(`m${i + 1}`));
    const note = makeMark("m51", { authorKind: "agent", author: agentCaller.instance });
    const h = harness(100, [...marks, note]);
    await h.publish([humanMark(1, { type: "mark.updated" }), humanMark(2, { type: "mark.updated", markId: note.id })]);
    const poll = await rpc(h, "events/poll", { name: "draugh.mark.updated", cursor: "0" });
    expect(poll?.result).toMatchObject({
      events: [{ eventId: "main:1", data: { mark: { text: marks[0]!.text } } }],
      cursor: "2",
    });
  });

  it("omits current agent notes when enriching a legacy review", async () => {
    const note = makeMark("m2", { authorKind: "agent", author: agentCaller.instance });
    const h = harness(100, [mark, note]);
    await h.publish([
      humanMark(1, { type: "review.submitted", cardId: null, markId: note.id, markIds: [note.id, mark.id] }),
    ]);
    const snapshot = vi.spyOn(h.workspace.main, "snapshot");
    const review = await rpc(h, "events/poll", { name: "draugh.review.submitted", cursor: "0" });
    expect(review?.result).toMatchObject({ events: [{ data: { marks: [{ id: mark.id }] } }] });
    expect(JSON.stringify(review)).not.toContain(note.author);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it("returns matching events after the cursor, enriched with the mark and card, skipping the caller's own", async () => {
    const h = harness();
    await h.publish([
      makeEvent(1, { cardId: hero.id }),
      humanMark(3),
      makeEvent(4, { instance: humanCaller.instance, cardId: hero.id }),
      humanMark(5, { cardId: cid("other"), markId: mid("m9") }),
      makeEvent(6, { instance: humanCaller.instance, cardId: null, type: "card.placed" }),
    ]);
    const marks = await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "0" });
    expect(marks?.result).toEqual({
      resultType: "complete",
      events: [
        {
          eventId: "main:3",
          name: "draugh.mark.created",
          timestamp: "2026-01-15T10:00:00.000Z",
          data: {
            boardId: "main",
            seq: 3,
            type: "mark.created",
            instance: "tri@mac",
            authorKind: "human",
            cardId: "hero",
            markId: "m1",
            summary: "tri@mac mark.created mark m1 on card hero (board main)",
            mark: {
              text: "tighten this headline",
              status: "open",
              author: "tri@mac",
              selector: "h1.title",
              snippet: "Old",
            },
            card: { title: "Hero", kind: "md" },
          },
        },
        expect.objectContaining({ eventId: "main:5", data: expect.not.objectContaining({ mark: expect.anything() }) }),
      ],
      cursor: "6",
      truncated: false,
      hasMore: false,
      nextPollMs: 5_000,
    });
    const written = await rpc(h, "events/poll", {
      name: "draugh.card.written",
      cursor: "0",
      arguments: { cardId: "hero" },
    });
    expect(written?.result).toMatchObject({ events: [{ eventId: "main:4", data: { card: { title: "Hero" } } }] });
    const mine = await rpc(h, "events/poll", { name: "draugh.card.written", cursor: "0" }, humanCaller);
    expect(mine?.result).toMatchObject({ events: [{ eventId: "main:1" }, { eventId: "main:4" }] });
    const board = await rpc(h, "events/poll", { name: "draugh.board.updated", cursor: "0" });
    expect(board?.result).toMatchObject({
      events: [{ eventId: "main:6", data: expect.not.objectContaining({ card: expect.anything() }) }],
    });

    await h.publish([
      makeEvent(7, {
        type: "review.submitted",
        instance: humanCaller.instance,
        authorKind: "human",
        cardId: hero.id,
        markId: mark.id,
        markIds: [mark.id, mid("m99")],
        message: "ready for v2",
      }),
      makeEvent(8, {
        type: "review.submitted",
        instance: humanCaller.instance,
        authorKind: "human",
        cardId: null,
        markId: null,
        markIds: [mid("m99")],
      }),
    ]);
    const submitted = await rpc(h, "events/poll", { name: "draugh.review.submitted", cursor: "0" });
    expect(submitted?.result).toMatchObject({
      events: [
        {
          eventId: "main:7",
          name: "draugh.review.submitted",
          data: {
            markIds: ["m1", "m99"],
            message: "ready for v2",
            marks: [
              {
                id: "m1",
                cardId: "hero",
                text: "tighten this headline",
                status: "open",
                author: "tri@mac",
                selector: "h1.title",
                snippet: "Old",
              },
            ],
            card: { title: "Hero", kind: "md" },
          },
        },
        {
          eventId: "main:8",
          data: expect.not.objectContaining({ marks: expect.anything() }),
        },
      ],
    });
  });

  it("pages with maxEvents, keeps a cursor ahead of the head, and flags truncation", async () => {
    const h = harness(2);
    await h.publish([humanMark(1), humanMark(2), humanMark(3), humanMark(4)]);
    expect(
      (await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "2", maxEvents: 1 }))?.result,
    ).toMatchObject({
      events: [{ eventId: "main:3" }],
      cursor: "3",
      hasMore: true,
      truncated: false,
    });
    expect(
      (await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "3", maxEvents: 1 }))?.result,
    ).toMatchObject({
      events: [{ eventId: "main:4" }],
      cursor: "4",
      hasMore: false,
    });
    expect((await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "9" }))?.result).toMatchObject({
      events: [],
      cursor: "9",
    });
    expect((await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "1" }))?.result).toMatchObject({
      events: [{ eventId: "main:3" }, { eventId: "main:4" }],
      truncated: true,
    });
    expect((await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "2" }))?.result).toMatchObject({
      truncated: false,
    });
  });

  it("skips events older than maxAgeMs and reports them as truncated", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const h = harness();
    await h.publish([humanMark(1), humanMark(2, { at: "2026-01-15T11:59:00.000Z" })]);
    const poll = (maxAgeMs: number) => rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "0", maxAgeMs });
    expect((await poll(60_000))?.result).toMatchObject({ events: [{ eventId: "main:2" }], truncated: true });
    expect((await poll(59_999))?.result).toMatchObject({ events: [], truncated: true });
    expect((await poll(7_200_000))?.result).toMatchObject({ events: [{}, {}], truncated: false });
  });

  it("retains submitted text across edits and resolves legacy ids beyond the first page", async () => {
    const marks = Array.from({ length: 51 }, (_, i) =>
      makeMark(`m${i + 1}`, { seq: i + 1, text: "submitted", target: mark.target }),
    );
    const h = harness(100, marks);
    const id = mid("m51");
    const result = await h.workspace.main.submitFeedback({ markIds: [id] }, humanCaller);
    await h.workspace.main.updateMark(id, { text: "unsent draft" }, humanCaller);
    const pollReviews = () => rpc(h, "events/poll", { name: "draugh.review.submitted", cursor: "0" });
    const list = vi.spyOn(h.workspace.main, "listMarks");
    const original = await pollReviews();
    expect(original?.result).toMatchObject({
      events: [{ data: { mark: { text: "submitted" }, marks: [{ id, text: "submitted", cardId: hero.id }] } }],
    });
    expect(JSON.stringify(original)).not.toContain("unsent draft");
    expect(list).not.toHaveBeenCalled();
    await h.workspace.main.resolveMark(id, humanCaller);
    await h.publish([humanMark(result.seq + 3, { type: "review.submitted", markId: id, markIds: [id] })]);
    expect((await pollReviews())?.result).toMatchObject({
      events: [
        { data: { marks: [{ id, text: "submitted", status: "open" }] } },
        { data: { markSource: "current", marks: [{ id, text: "unsent draft", status: "resolved" }] } },
      ],
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith(
      { status: "all", cursor: encodeMarkCursor({ seq: 50, id: mid("m50") }) },
      agentCaller,
    );
  });

  it("replays submitted reviews across the retained window and advances past filtered pages", () =>
    withTempBoard(async (dir) => {
      await open(dir);
      const h = harness(2, [], eventLog(sql, dir));
      const poll = (cursor: string | null, cardId = "hero") =>
        rpc(h, "events/poll", { name: "draugh.review.submitted", cursor, arguments: { cardId } });
      const review = humanMark(1, { type: "review.submitted", message: "original", markId: null });
      await h.publish([review]);
      await sql`insert into draugh_events(board,seq,event)
        select ${boardKey(dir)}, n, jsonb_set(${JSON.stringify(makeEvent(1, { type: "canvas.updated" }))}::text::jsonb,'{seq}',to_jsonb(n))::text
        from generate_series(2,1001) n`;
      expect((await poll(null))?.result).toMatchObject({ events: [], cursor: "1001", hasMore: false });
      expect((await poll("0"))?.result).toMatchObject({
        events: [{ data: { seq: 1, message: "original" } }],
        cursor: "1001",
        truncated: false,
        hasMore: false,
      });
      expect((await poll("1"))?.result).toMatchObject({ events: [], cursor: "1001" });
      await h.publish(Array.from({ length: 50 }, (_, i) => ({ ...review, seq: 1002 + i })));
      expect((await poll("0", "other"))?.result).toMatchObject({ events: [], cursor: "1050", hasMore: true });
      expect((await poll("1050"))?.result).toMatchObject({
        events: [{ data: { seq: 1051 } }],
        cursor: "1051",
        hasMore: false,
      });
      expect((await poll("1051"))?.result).toMatchObject({ events: [], cursor: "1051", hasMore: false });
    }));

  it("polls another board by boardId", async () => {
    const h = harness();
    const created = await h.workspace.createBoard({ projectId: pid("default"), name: "Retry flow" }, humanCaller);
    const ports = h.workspaceStore.boards.get(created.id);
    await Effect.runPromise(ports?.bus.publish(humanMark(1, { markId: null, cardId: null })) ?? Effect.void);
    const res = await rpc(h, "events/poll", {
      name: "draugh.mark.created",
      cursor: "0",
      arguments: { boardId: created.id },
    });
    expect(created.generation).toBeTruthy();
    expect(field(res, "boardGeneration")).toBe(created.generation);
    await h.workspace.deleteBoard(created.id, humanCaller);
    const fresh = await h.workspace.createBoard({ projectId: pid("default"), name: "Retry flow" }, humanCaller);
    expect(fresh.generation).not.toBe(created.generation);
    expect(res?.result).toMatchObject({ events: [{ eventId: "retry-flow:1", data: { boardId: "retry-flow" } }] });
  });

  it("rejects unknown events, bad params and cursors, unknown boards, and missing scopes", async () => {
    const h = harness();
    expect((await rpc(h, "events/poll", { name: "draugh.mark.acked" }))?.error).toEqual({
      code: -32023,
      message: 'Unknown event "draugh.mark.acked"; call events/list.',
      data: { kind: "event" },
    });
    expect((await rpc(h, "events/poll", undefined))?.error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("Invalid events/poll params: "),
    });
    expect(code(await rpc(h, "events/poll", { name: "draugh.mark.created", maxEvents: 0 }))).toBe(-32602);
    await h.publish(Array.from({ length: 51 }, (_, index) => humanMark(index + 1)));
    const capped = await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "0", maxEvents: 100 });
    expect(capped?.result).toMatchObject({ cursor: "50", hasMore: true, events: { length: 50 } });
    expect(code(await rpc(h, "events/poll", { name: "draugh.mark.created", maxAgeMs: -1 }))).toBe(-32602);
    expect((await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "x1" }))?.error).toEqual({
      code: -32602,
      message: 'Unknown cursor "x1"; poll with cursor null to start from now.',
    });
    expect(code(await rpc(h, "events/poll", { name: "draugh.mark.created", cursor: "1x" }))).toBe(-32602);
    expect(
      code(await rpc(h, "events/poll", { name: "draugh.mark.created", arguments: { boardId: bid("ghost") } })),
    ).toBe(-32023);
    expect(code(await rpc(h, "events/poll", { name: "draugh.mark.created", arguments: { boardId: "Side.V2" } }))).toBe(
      -32023,
    );
    const blind = { ...agentCaller, scopes: new Set<never>() };
    expect(code(await rpc(h, "events/poll", { name: "draugh.mark.created" }, blind))).toBe(-32024);
    const line = await handleMcpLineJson(
      '{"jsonrpc":"2.0","id":3,"method":"events/poll","params":{"name":"nope"}}',
      h.workspace,
      agentCaller,
    );
    expect(JSON.parse(line ?? "")).toMatchObject({ id: 3, error: { code: -32023 } });
  });
});

describe("adapters/mcp/events events/subscribe", () => {
  const subscribe = (h: Harness, overrides: Record<string, unknown> = {}, caller: Caller = humanCaller) =>
    rpc(
      h,
      "events/subscribe",
      {
        name: "draugh.mark.created",
        arguments: { cardId: "hero" },
        delivery: { mode: "webhook", url: "https://100.101.1.2:8443/hook", secret: SECRET },
        ...overrides,
      },
      caller,
    );

  it("routes a multi-Card review to each submitted Card for polls and webhooks", async () => {
    const h = harness(100, [mark, makeMark("m2", { seq: 4, target: { ...mark.target, cardId: cid("second") } })]);
    const name = "draugh.review.submitted";
    await subscribe(h, { name, arguments: { cardId: "second" } });
    const delivered = h.recorder.next();
    const submission = await h.workspace.main.submitFeedback({}, humanCaller);
    const poll = async (cardId: string) =>
      (await rpc(h, "events/poll", { name, arguments: { cardId }, cursor: "0" }))?.result;
    for (const id of ["hero", "second"])
      expect(await poll(id)).toMatchObject({ events: [{ data: { seq: submission.seq } }] });
    expect(await poll("absent")).toMatchObject({ events: [] });
    expect(JSON.parse((await delivered).body)).toMatchObject({ name, data: { seq: submission.seq, cardId: null } });
  });

  it("registers an idempotent, card-filtered webhook and delivers SEP-3415 occurrences to it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const h = harness();
    const first = await subscribe(h);
    expect(first?.result).toEqual({
      resultType: "complete",
      id: expect.stringMatching(/^sub_[0-9a-f]{16}$/),
      refreshBefore: "2026-01-15T13:00:00.000Z",
      cursor: null,
      truncated: false,
    });
    const again = await subscribe(h);
    expect(again?.result).toMatchObject({ id: field(first, "id") });
    const elsewhere = await subscribe(h, { arguments: {} });
    expect(field(elsewhere, "id")).not.toBe(field(first, "id"));
    await rpc(
      h,
      "events/unsubscribe",
      { name: "draugh.mark.created", delivery: { url: "https://100.101.1.2:8443/hook" } },
      humanCaller,
    );

    const delivered = h.recorder.next();
    await h.publish([humanMark(1, { cardId: cid("other") }), humanMark(2)]);
    const delivery = await delivered;
    expect(delivery.headers["x-mcp-subscription-id"]).toBe(field(first, "id"));
    expect(JSON.parse(delivery.body)).toMatchObject({ eventId: "main:2", name: "draugh.mark.created", cursor: null });
    expect(h.recorder.deliveries).toHaveLength(1);
  });

  it("grants TTLs between one minute and one day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const h = harness();
    const granted = async (ttlMs: number | null) => field(await subscribe(h, { ttlMs }), "refreshBefore");
    expect(await granted(null)).toBe("2026-01-16T12:00:00.000Z");
    expect(await granted(1_000)).toBe("2026-01-15T12:01:00.000Z");
    expect(await granted(120_000)).toBe("2026-01-15T12:02:00.000Z");
    expect(await granted(1e12)).toBe("2026-01-16T12:00:00.000Z");
  });

  it("rejects plain http, malformed secrets, unknown events, disallowed hosts, and missing scopes", async () => {
    const h = harness();
    const delivery = (patch: Record<string, string>) => ({
      delivery: { url: "https://100.101.1.2/hook", secret: SECRET, ...patch },
    });
    expect((await subscribe(h, delivery({ url: "http://100.101.1.2/hook" })))?.error).toEqual({
      code: -32602,
      message: "delivery.url must be an https URL.",
    });
    expect(code(await subscribe(h, delivery({ url: "https://127.0.0.1:4242/hook" })))).toBe(-32602);
    expect(code(await subscribe(h, delivery({ url: "nope" })))).toBe(-32602);
    const oversized = `whsec_${Buffer.alloc(65).toString("base64")}`;
    for (const secret of ["whsec_short", oversized, "nope", `${SECRET}!`, `x${SECRET}`]) {
      expect((await subscribe(h, delivery({ secret })))?.error?.message).toContain("whsec_ + base64 of 24-64 bytes");
    }
    for (const bytes of [24, 64]) {
      expect(
        (await subscribe(h, delivery({ secret: `whsec_${Buffer.alloc(bytes).toString("base64")}` })))?.result,
      ).toBeDefined();
    }
    expect(code(await subscribe(h, { name: "draugh.nope" }))).toBe(-32023);
    expect(await subscribe(h, { delivery: {} })).toMatchObject({
      error: { message: expect.stringContaining("Invalid events/subscribe params: ") },
    });
    expect((await subscribe(h, delivery({ url: "https://example.com/hook" })))?.error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("DESK_WEBHOOK_ALLOWED_HOSTS"),
    });
    expect(code(await subscribe(h, {}, agentCaller))).toBe(-32024);
  });
});

describe("adapters/mcp/events events/unsubscribe", () => {
  it("removes the subscription with the same key, then reports it missing", async () => {
    const h = harness();
    const key = {
      name: "draugh.card.written",
      arguments: { boardId: "main" },
      delivery: { url: "https://100.101.1.2/h" },
    };
    await rpc(h, "events/subscribe", { ...key, delivery: { ...key.delivery, secret: SECRET } }, humanCaller);
    expect((await rpc(h, "events/unsubscribe", { ...key, arguments: {} }, humanCaller))?.result).toEqual({});
    expect((await rpc(h, "events/unsubscribe", key, humanCaller))?.error).toEqual({
      code: -32023,
      message: "No subscription matches that key.",
      data: { kind: "subscription" },
    });
    expect((await rpc(h, "events/unsubscribe", { ...key, name: "draugh.x" }, humanCaller))?.error).toEqual({
      code: -32023,
      message: 'Unknown event "draugh.x"; call events/list.',
      data: { kind: "event" },
    });
    expect((await rpc(h, "events/unsubscribe", {}, humanCaller))?.error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("Invalid events/unsubscribe params: "),
    });
  });
});

describe("adapters/mcp/events outcomeOf", () => {
  it("maps desk errors to SEP-3415 codes and anything else to an internal error", () => {
    expect(outcomeOf(new BadRequestError({ message: "bad", issues: [] }))).toEqual({
      error: { code: -32602, message: "bad" },
    });
    expect(outcomeOf(new NotFoundError({ message: "gone" }))).toEqual({ error: { code: -32023, message: "gone" } });
    expect(outcomeOf(new UnauthorizedError({ message: "who" }))).toEqual({ error: { code: -32024, message: "who" } });
    expect(outcomeOf(new ConflictError({ message: "stale", currentBaseVersion: null }))).toEqual({
      error: { code: -32603, message: "stale" },
    });
    expect(outcomeOf(new Error("disk"))).toEqual({ error: { code: -32603, message: "disk" } });
    expect(outcomeOf("boom")).toEqual({ error: { code: -32603, message: "boom" } });
  });
});

describe("adapters/mcp/review-tools poll_reviews", () => {
  const T3_HOOK = "https://relay.t3.codes/v1/hooks/a/b/c";
  const pollReviews = async (h: Harness, cursors: Record<string, string | null>, caller?: Caller) => {
    const res = await rpc(h, "tools/call", { name: "poll_reviews", arguments: { cursors } }, caller);
    return res?.result as { structuredContent: { reviews: string[]; cursors: Record<string, string> } };
  };

  it("returns each review once, written out for the agent, and leaves out agents' own", async () => {
    const h = harness();
    const start = (await pollReviews(h, { main: null })).structuredContent;
    expect(start).toEqual({ reviews: [], cursors: { main: expect.stringMatching(/^\d+@$/) } });
    const { seq } = await h.workspace.main.submitFeedback({ message: "Shorter please" }, humanCaller);
    await h.publish([humanMark(seq + 1, { type: "review.submitted", authorKind: "agent", message: "from an agent" })]);
    const next = (await pollReviews(h, start.cursors)).structuredContent;
    expect(next.reviews).toHaveLength(1);
    expect(next.reviews[0]).toContain("on board main (1 mark):");
    expect(next.reviews[0]).toContain('"Shorter please"');
    expect(next.reviews[0]).toContain("- m1 (on card hero)");
    expect(next.reviews[0]).not.toContain("Legacy review");
    expect(next.cursors).toEqual({ main: `${seq + 1}@` });
    expect((await pollReviews(h, next.cursors)).structuredContent).toEqual({ reviews: [], cursors: next.cursors });
  });

  it("leaves reviews to the board's connected thread, and does not repeat a delivered one after a disconnect", async () => {
    const h = harness();
    const start = (await pollReviews(h, { main: null })).structuredContent;
    await h.workspace.connectThread(bid("main"), T3_HOOK, humanCaller);
    const { seq } = await h.workspace.main.submitFeedback({ message: "For the thread" }, humanCaller);
    h.workspaceStore.threadSeqs.set("main", seq);
    const taken = (await pollReviews(h, start.cursors)).structuredContent;
    expect(taken).toEqual({ reviews: [], cursors: { main: `${seq}@` } });
    await h.workspace.disconnectThread(bid("main"), T3_HOOK, humanCaller);
    expect((await pollReviews(h, taken.cursors)).structuredContent.reviews).toEqual([]);
  });

  it("hands over a review the thread never received once that thread is gone", async () => {
    const h = harness();
    await h.workspace.connectThread(bid("main"), T3_HOOK, humanCaller);
    await h.workspace.main.submitFeedback({ message: "Delivered first" }, humanCaller);
    const { seq } = await h.workspace.main.submitFeedback({ message: "Delivered next" }, humanCaller);
    h.workspaceStore.threadSeqs.set("main", seq);
    const lost = await h.workspace.main.submitFeedback({ message: "Lost with the thread" }, humanCaller);
    const held = (await pollReviews(h, { main: "0@" })).structuredContent;
    expect(held).toEqual({ reviews: [], cursors: { main: `${lost.seq - 1}@` } });
    await h.workspace.disconnectThread(bid("main"), T3_HOOK, humanCaller);
    const { reviews } = (await pollReviews(h, held.cursors)).structuredContent;
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toContain("Lost with the thread");
  });

  describe("with several sessions on one board", () => {
    const name = "draugh.review.submitted";
    const plugin = async (h: Harness, session: string, cursor: string | null, claims: string[] = []) => {
      const args = { cursors: { main: cursor }, session, claims };
      const res = await rpc(h, "tools/call", { name: "poll_reviews", arguments: args });
      const page = res?.result as { structuredContent: { reviews: string[]; cursors: Record<string, string> } };
      return { count: page.structuredContent.reviews.length, cursor: page.structuredContent.cursors["main"] ?? null };
    };
    const events = async (h: Harness, caller: Caller, cursor: string | null, session?: object) => {
      const params = { name, arguments: { boardId: "main" }, cursor, ...(session === undefined ? {} : { session }) };
      const page = (await rpc(h, "events/poll", params, caller))?.result as {
        events: unknown[];
        cursor: string;
        hasMore: boolean;
      };
      expect(page.hasMore).toBe(false);
      return { count: page.events.length, cursor: page.cursor };
    };
    const receiverOn = (h: Harness) => h.workspaceStore.receivers.get("main");
    const submit = (h: Harness) => h.workspace.main.submitFeedback({ message: "Make it blue" }, humanCaller);

    it("gives a review only to the session that changed the board last", async () => {
      const h = harness();
      const a = await plugin(h, "a", null, ["main"]);
      const b = await plugin(h, "b", null, ["main"]);
      const watch = await events(h, agentCaller, "0", { id: "watch", claims: false });
      const { seq } = await submit(h);
      expect(await plugin(h, "a", a.cursor)).toEqual({ count: 0, cursor: `${seq - 1}@` });
      expect(await events(h, agentCaller, watch.cursor, { id: "watch", claims: false })).toMatchObject({
        count: 0,
      });
      expect(await plugin(h, "b", b.cursor)).toEqual({ count: 1, cursor: `${seq}@` });
      expect(await plugin(h, "a", `${seq - 1}@`, ["main"])).toEqual({ count: 0, cursor: `${seq}@` });
    });

    it("lets an agent that subscribes take the board over, and a connected thread take it from everyone", async () => {
      const h = harness();
      const other = { ...agentCaller, instance: iid("claude@mac") };
      const a = await plugin(h, "a", null, ["main"]);
      const subscribed = await events(h, other, null);
      const { seq } = await submit(h);
      expect((await plugin(h, "a", a.cursor)).count).toBe(0);
      expect(await events(h, other, subscribed.cursor)).toEqual({ count: 1, cursor: String(seq) });
      await h.workspace.connectThread(bid("main"), T3_HOOK, humanCaller);
      h.workspaceStore.threadSeqs.set("main", seq);
      await submit(h);
      expect((await events(h, other, String(seq))).count).toBe(0);
      expect((await events(h, other, null)).count).toBe(0);
    });

    it("knows an agent that names no session by its instance, and claims for it only on its first poll", async () => {
      const h = harness();
      const other = { ...agentCaller, instance: iid("claude@mac") };
      await events(h, other, null);
      expect(receiverOn(h)?.receiver).toBe("claude@mac");
      await events(h, agentCaller, "0");
      expect(receiverOn(h)?.receiver).toBe("claude@mac");
    });

    it("starts a session that is not the receiver from now, past a review still waiting for the receiver", async () => {
      const h = harness();
      await events(h, agentCaller, null, { id: "a", claims: true });
      const { seq } = await submit(h);
      expect(await events(h, agentCaller, null, { id: "b", claims: false })).toEqual({ count: 0, cursor: String(seq) });
    });

    it("hands nothing over when there are no new reviews", async () => {
      const h = harness();
      await events(h, agentCaller, "0");
      await h.publish([humanMark(1)]);
      expect(await events(h, agentCaller, "0")).toEqual({ count: 0, cursor: "1" });
      expect(receiverOn(h)?.seq).toBe(0);
    });

    it("hands over nothing when another session claims the board during the poll", async () => {
      const h = harness();
      const a = await events(h, agentCaller, null);
      await submit(h);
      const board = h.workspace.board;
      const late: Harness = {
        ...h,
        workspace: {
          ...h.workspace,
          board: (id) => {
            h.workspaceStore.receivers.set("main", { receiver: "b", seq: Number(a.cursor) });
            return board(id);
          },
          listenForReviews: async () => ({ isReceiver: true, seq: Number(a.cursor) }),
        },
      };
      expect(await events(late, agentCaller, a.cursor)).toEqual({ count: 0, cursor: a.cursor });
    });

    it("reads no reviews when the cursor it would read from is at or past the board's seq", async () => {
      const h = harness();
      const reads: number[] = [];
      const nothing = { events: [], truncated: false, hasMore: false, reads: [] };
      const poll = async (turn: ReviewTurn, cursor: string | null) => {
        const workspace: Harness["workspace"] = {
          ...h.workspace,
          board: async (id) => {
            const board = await h.workspace.board(id);
            const replayEvents: typeof board.replayEvents = (since, ...rest) => {
              reads.push(since);
              return board.replayEvents(since, ...rest);
            };
            return { ...board, replayEvents };
          },
          listenForReviews: async () => turn,
        };
        const params = { name, arguments: { boardId: "main" }, cursor };
        const page = (await rpc({ ...h, workspace }, "events/poll", params, agentCaller))?.result as object;
        return { ...page, reads: reads.splice(0) };
      };
      expect(await poll({ isReceiver: true, seq: 5, head: 5 }, "2")).toMatchObject({ ...nothing, cursor: "5" });
      expect(await poll({ isReceiver: true, seq: 4, head: 5 }, "9")).toMatchObject({ reads: [4] });
      expect(await poll({ isReceiver: false, seq: 1, head: 5 }, "6")).toMatchObject({ ...nothing, cursor: "6" });
      expect(await poll({ isReceiver: false, seq: 9, head: 5 }, "4")).toMatchObject({ reads: [4] });
      expect(await poll({ isReceiver: true, seq: null, head: 0 }, null)).toMatchObject({
        reads: [Number.MAX_SAFE_INTEGER],
      });
      expect(await poll({ isReceiver: true, seq: 9 }, "9")).toMatchObject({ reads: [9] });
    });

    it("tells every session about other events", async () => {
      const h = harness();
      await h.publish([humanMark(1)]);
      const poll = (instance: string) =>
        rpc(
          h,
          "events/poll",
          { name: "draugh.mark.created", cursor: "0" },
          { ...agentCaller, instance: iid(instance) },
        );
      expect((await poll("claude@mac"))?.result).toMatchObject({ events: [{}] });
      expect((await poll("codex@mac"))?.result).toMatchObject({ events: [{}] });
    });
  });

  it("says when mark details come from the board as it is now", async () => {
    const h = harness();
    await h.publish([humanMark(1, { type: "review.submitted", markIds: [mark.id] })]);
    expect((await pollReviews(h, { main: "0@" })).structuredContent.reviews[0]).toContain("Legacy review");
  });

  it("starts a recreated board from its first review and drops a deleted one", async () => {
    const h = harness();
    const review = { type: "review.submitted", markId: null, cardId: null } as const;
    const create = () => h.workspace.createBoard({ projectId: pid("default"), name: "Side" }, humanCaller);
    const send = (seq: number, message: string) =>
      Effect.runPromise(
        h.workspaceStore.boards.get(bid("side"))?.bus.publish(humanMark(seq, { ...review, message })) ?? Effect.void,
      );
    const first = await create();
    await send(5, "old");
    const before = (await pollReviews(h, { side: "0@old" })).structuredContent;
    expect(before.reviews).toHaveLength(1);
    expect(before.cursors).toEqual({ side: `5@${first.generation}` });
    await h.workspace.deleteBoard(first.id, humanCaller);
    expect((await pollReviews(h, { ...before.cursors, main: null })).structuredContent).toEqual({
      reviews: [],
      cursors: { main: expect.any(String) },
    });
    await create();
    await send(1, "new");
    const after = (await pollReviews(h, before.cursors)).structuredContent;
    expect(after.reviews).toHaveLength(1);
    expect(after.reviews[0]).toContain('"new"');
    expect((await pollReviews(h, { side: null })).structuredContent).toEqual({ reviews: [], cursors: after.cursors });
  });

  it("fails on a bad cursor or a refusal instead of forgetting the board", async () => {
    const h = harness();
    expect(await pollReviews(h, { main: "x@" })).toMatchObject({ isError: true });
    const board: typeof h.workspace.board = (id) =>
      id === "side" ? Promise.reject(new UnauthorizedError({ message: "who" })) : h.workspace.board(id);
    const refusing = { ...h, workspace: { ...h.workspace, board } };
    expect(await pollReviews(refusing, { side: null })).toMatchObject({ isError: true });
  });
});
