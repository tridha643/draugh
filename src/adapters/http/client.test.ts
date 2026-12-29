import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  cid,
  humanCaller,
  iid,
  makeCard,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeFakeWorkspaceStore,
  makeMark,
  mid,
  pid,
  runWorkspace,
} from "../../../test/fakes.ts";
import { makeAuthHandlers } from "../../control/handlers.ts";
import type { Caller, DeskEvent } from "../../domain/api.ts";
import { baseVersionOf } from "../../domain/board-ids.ts";
import { MAX_SSE_FRAME_BYTES } from "../../domain/limits.ts";
import { runStdioMcp } from "../mcp/server.ts";
import { failureMessage, fetchDesignGuide, forwardMcpLine, httpBoardClient, type HttpClientOptions } from "./client.ts";
import { createDeskHttpServer } from "./server.ts";

const listening: Array<Server> = [];
afterEach(async () => {
  await Promise.all(
    listening.splice(0).map(
      (server) =>
        new Promise((done) => {
          server.closeAllConnections();
          server.close(done);
        }),
    ),
  );
});

const serve = async () => {
  const layer = Layer.mergeAll(
    makeFakeBoardStore({ cards: [makeCard("hero", { content: "x".repeat(9000) })], marks: [makeMark("m1")] }).layer,
    makeFakeCapture().layer,
    makeFakeEventBus().layer,
    makeFakeAuthStore(new Map([["127.0.0.1", iid("tri@mac")]])).layer,
    makeFakeWorkspaceStore().layer,
  );
  const { workspace } = runWorkspace(layer);
  const desk = createDeskHttpServer({
    workspace,
    auth: Effect.runSync(Effect.provide(makeAuthHandlers, layer)),
    tailnetOnly: true,
    sandboxOrigin: "http://127.0.0.1:4243",
  });
  listening.push(desk.server);
  await new Promise<void>((done) => desk.server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(desk.server.address() as AddressInfo).port}`, workspace };
};

const options = (url: string, overrides: Partial<HttpClientOptions> = {}): HttpClientOptions => ({
  url,
  token: null,
  board: null,
  fetchImpl: fetch,
  ...overrides,
});

const unreachable: typeof fetch = () => Promise.reject(new Error("connect ECONNREFUSED"));

describe("adapters/http/client failureMessage", () => {
  it("prefers the error envelope's code and message over the bare status", () => {
    expect(failureMessage(409, { error: { code: "conflict", message: "stale" } })).toBe("conflict: stale");
    expect(failureMessage(500, null)).toBe("HTTP 500");
    expect(failureMessage(502, { error: "nope" })).toBe("HTTP 502");
  });
});

describe("adapters/http/client httpBoardClient", () => {
  it("reads and writes a board over /v1, keeping every field the server sent", async () => {
    const { url } = await serve();
    const client = httpBoardClient(options(`${url}//`));
    const view = await client.snapshot();
    expect(view).toMatchObject({ seq: 1, cards: [{ id: "hero", kind: "html", title: "hero" }] });
    expect(view).toHaveProperty("edges");
    expect((await client.listMarks({ status: "open", limit: 5 })).items.map((mark) => mark.id)).toEqual(["m1"]);
    expect((await client.listMarks({ cursor: "" })).nextCursor).toBeNull();
    expect(await client.listMarks({})).toMatchObject({ items: [{ id: "m1", author: "tri@mac" }] });
    expect(await client.getCard(cid("hero"))).toMatchObject({ truncated: true, totalBytes: 9000 });
    expect(await client.getCard(cid("hero"), true)).toMatchObject({ truncated: false, content: "x".repeat(9000) });
    expect(await client.getCard(cid("ghost"), false)).toBeNull();
    const written = await client.putCard(cid("notes"), {
      kind: "md",
      content: "# hi",
      baseVersion: null,
      idempotencyKey: "k1",
      title: "Notes",
    });
    expect(written).toMatchObject({ id: "notes", title: "Notes", rev: 1 });
    expect(
      await client.putCard(cid("notes"), {
        kind: "md",
        content: { oldText: "hi", newText: "hello" },
        baseVersion: baseVersionOf("# hi"),
        idempotencyKey: "replace",
      }),
    ).toMatchObject({ rev: 2, title: "Notes" });
    expect(await client.getCard(cid("notes"))).toMatchObject({ content: "# hello" });
    await expect(
      client.putCard(cid("notes"), { kind: "md", content: "# v2", baseVersion: null, idempotencyKey: "k2" }),
    ).rejects.toThrow(/^conflict: /);
    expect(await client.ackMark(mid("m1"), { status: "working" })).toMatchObject({ mark: { id: "m1" } });
    expect(await client.ackMark(mid("m99"), { status: "seen" })).toBeNull();
    const asset = await client.uploadAsset({ contentType: "text/plain", bytes: Buffer.from("hi") });
    expect(asset).toMatchObject({ url: expect.stringMatching(/^\/a\/[0-9a-f]{32}\.txt$/), bytes: 2 });
    expect(await (await fetch(`${url}${asset.url}`)).text()).toBe("hi");
  });

  it("sends the bearer token and board header on every request", async () => {
    const { url, workspace } = await serve();
    await workspace.createProject({ name: "Auth" }, humanCaller);
    const created = await workspace.createBoard({ projectId: pid("auth"), name: "Retry" }, humanCaller);
    const board = httpBoardClient(options(url, { board: created.id }));
    expect((await board.snapshot()).cards).toEqual([]);
    await expect(httpBoardClient(options(url, { board: "nope" })).snapshot()).rejects.toThrow(
      "not_found: Board nope not found. Call list_projects for valid ids.",
    );
    await expect(httpBoardClient(options(url, { token: "bogus" })).snapshot()).rejects.toThrow(/^unauthorized: /);
    await expect(httpBoardClient(options(`${url}/missing-prefix`)).snapshot()).rejects.toThrow(/^not_found: route/);
  });

  it("long-polls feedback and streams events until the signal aborts", async () => {
    const { url, workspace } = await serve();
    const client = httpBoardClient(options(url));
    expect(await client.waitForFeedback(0.05)).toEqual({ items: [], nextSeq: 1 });
    const stop = new AbortController();
    const seen: Array<DeskEvent> = [];
    const streaming = (async () => {
      for await (const event of client.events(0, stop.signal)) {
        seen.push(event);
        if (event.type === "card.written") stop.abort();
      }
    })();
    await workspace.main.putCard(
      cid("live"),
      { kind: "md", content: "# live", baseVersion: null, idempotencyKey: "live" },
      { ...humanCaller, instance: iid("codex@vps-1") },
    );
    await streaming;
    expect(seen.map((event) => [event.type, event.cardId])).toEqual([["card.written", "live"]]);
    const denied = httpBoardClient(options(url, { token: "bogus" })).events(0, new AbortController().signal);
    await expect(denied[Symbol.asyncIterator]().next()).rejects.toThrow(/^unauthorized: /);
  });

  it("parses SSE frames split across chunks, even mid-character", async () => {
    const event = { seq: 2, type: "card.written", instance: "tri@mac", at: "café", cardId: "Live.V2", markId: null };
    const wire = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n: heartbeat\n\n`);
    const cut = wire.indexOf(0xa9);
    const chunked = async (): Promise<Response> =>
      new Response(
        new ReadableStream({
          start: (controller) => {
            controller.enqueue(wire.slice(0, cut));
            controller.enqueue(wire.slice(cut));
            controller.close();
          },
        }),
      );
    const seen: Array<DeskEvent> = [];
    const client = httpBoardClient(options("http://draugh.invalid", { fetchImpl: chunked }));
    for await (const parsed of client.events(0, new AbortController().signal)) seen.push(parsed);
    expect(seen).toEqual([event]);
  });

  it("requests JSON for card writes and Markdown for the guide, and reports server errors for both", async () => {
    const accepts: Array<string | null> = [];
    const recording = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      accepts.push(new Headers(init?.headers).get("accept"));
      return Response.json({ error: { code: "not_found", message: "gone" } }, { status: 404 });
    };
    const opts = options("http://draugh.invalid", { fetchImpl: recording });
    const client = httpBoardClient(opts);
    await expect(
      client.putCard(cid("x"), { kind: "md", content: "", baseVersion: null, idempotencyKey: "k" }),
    ).rejects.toThrow("gone");
    await expect(fetchDesignGuide(opts)).rejects.toThrow("not_found: gone");
    expect(accepts).toEqual(["application/json", "text/markdown"]);
  });

  it("labels JSON request bodies as application/json", async () => {
    const types: Array<string | null> = [];
    const recording = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      types.push(headers.get("content-type"));
      expect(headers.has("mcp-protocol-version")).toBe(false);
      return Response.json({ id: "notes" });
    };
    const opts = options("http://draugh.invalid", { fetchImpl: recording });
    await httpBoardClient(opts).putCard(cid("notes"), {
      kind: "md",
      content: "# hi",
      baseVersion: null,
      idempotencyKey: "k1",
    });
    await forwardMcpLine(opts)('{"jsonrpc":"2.0","id":1,"method":"ping"}');
    expect(types).toEqual(["application/json", "application/json"]);
  });

  it("rethrows stream failures that no abort caused", async () => {
    const broken = async (): Promise<Response> =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.error(new Error("socket hang up")),
        }),
      );
    const events = httpBoardClient(options("http://draugh.invalid", { fetchImpl: broken })).events(
      0,
      new AbortController().signal,
    );
    await expect(events[Symbol.asyncIterator]().next()).rejects.toThrow("socket hang up");
  });

  it("rejects oversized SSE frames without unbounded buffering", async () => {
    const oversized = async (): Promise<Response> =>
      new Response(
        new ReadableStream({
          start: (controller) => {
            controller.enqueue(new Uint8Array(MAX_SSE_FRAME_BYTES + 1).fill(0x61));
            controller.close();
          },
        }),
      );
    const events = httpBoardClient(options("http://draugh.invalid", { fetchImpl: oversized })).events(
      0,
      new AbortController().signal,
    );
    await expect(events[Symbol.asyncIterator]().next()).rejects.toThrow(
      `SSE frame exceeds ${MAX_SSE_FRAME_BYTES} byte limit`,
    );
  });
});

describe("adapters/http/client forwardMcpLine", () => {
  it("forwards JSON-RPC lines to /mcp and stays silent for notifications", async () => {
    const { url } = await serve();
    const forward = forwardMcpLine(options(url));
    const listed = JSON.parse((await forward('{"jsonrpc":"2.0","id":1,"method":"tools/list"}')) ?? "null");
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toContain("upload_asset");
    expect(await forward('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toBeNull();
  });

  it("adds the headers the stateless protocol requires and passes its refusals on", async () => {
    const { url } = await serve();
    const forward = forwardMcpLine(options(url));
    const ask = async (method: string, version: string, params = {}) => {
      const _meta = {
        "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientCapabilities": {},
      };
      return JSON.parse(
        (await forward(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }))) ?? "null",
      );
    };
    const poll = await ask("events/poll", "2026-07-28", { name: "draugh.review.submitted" });
    expect(poll.result.resultType).toBe("complete");
    const accented = await ask("tools/call", "2026-07-28", { name: "café " });
    expect(accented.error.message).toMatch(/^Unknown tool "café "/);
    expect((await ask("tools/list", "2099-01-01")).error.code).toBe(-32022);
  });

  it("ends a cancelled wait on the server, so the next wait gets the mark", async () => {
    const { url, workspace } = await serve();
    const held = async () => (await (await fetch(`${url}/health`)).json()).heldConnections;
    const input = new PassThrough();
    const output = new PassThrough();
    runStdioMcp(forwardMcpLine(options(url)), input, output);
    const call = (id: number, timeoutSec: number) =>
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "wait_for_feedback", arguments: { timeoutSec } } })}\n`,
      );
    const reply = async () => JSON.parse(String((await once(output, "data"))[0]));
    call(1, 60);
    while ((await held()) === 0);
    input.write('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}\n');
    while ((await held()) === 1);
    const ana: Caller = { ...humanCaller, instance: iid("ana@mac") };
    const mark = await workspace.main.createMark(
      {
        text: "new",
        target: { cardId: cid("hero"), x: 0, y: 0, w: 1, h: 1 },
        anchor: { x: 0, y: 0 },
        strokes: [],
        shapes: [],
      },
      ana,
    );
    call(2, 0);
    expect(await reply()).toMatchObject({ id: 2, result: { structuredContent: { items: [{ id: mark.id }] } } });
  });

  it("turns HTTP and transport failures into JSON-RPC errors for requests only", async () => {
    const { url } = await serve();
    const denied = await forwardMcpLine(options(url, { token: "bogus" }))('{"jsonrpc":"2.0","id":"a","method":"ping"}');
    expect(JSON.parse(denied ?? "null")).toEqual({
      jsonrpc: "2.0",
      id: "a",
      error: {
        code: -32603,
        message: `Draugh at ${url} failed: unauthorized: invalid or revoked bearer token; enroll again`,
      },
    });
    const offline = forwardMcpLine(options("http://draugh.invalid", { fetchImpl: unreachable }));
    expect(JSON.parse((await offline('{"jsonrpc":"2.0","id":7,"method":"ping"}')) ?? "null")).toMatchObject({
      id: 7,
      error: { message: "Draugh at http://draugh.invalid failed: connect ECONNREFUSED" },
    });
    expect(await offline('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toBeNull();
    expect(await offline("not json")).toBeNull();
    const thrown = forwardMcpLine(options("http://draugh.invalid", { fetchImpl: () => Promise.reject("boom") }));
    expect(JSON.parse((await thrown('{"id":1}')) ?? "null")).toMatchObject({
      error: { message: "Draugh at http://draugh.invalid failed: boom" },
    });
  });
});
