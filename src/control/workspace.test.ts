import { Effect, Exit, Layer, Scope, Stream } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  bid,
  cid,
  humanCaller,
  iid,
  makeEvent,
  makeFakeAssetStore,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeFakeWorkspaceStore,
  runWorkspace,
  pid,
  type FakeWorkspaceStore,
} from "../../test/fakes.ts";
import type { Caller, DeskApiHandlers, DeskEvent } from "../domain/api.ts";
import { assetAddress } from "../domain/assets.ts";
import { boardListView } from "../domain/views.ts";
import { DEFAULT_BOARD_ID, DEFAULT_PROJECT_ID, type WorkspaceHandlers } from "../domain/workspace.ts";
import { AssetStore } from "../ports/assets.ts";
import { BoardStore } from "../ports/board-store.ts";
import { InternalError } from "../ports/errors.ts";
import { WorkspaceStore, type WorkspaceStoreShape } from "../ports/workspace.ts";

const reader: Caller = { kind: "agent", instance: iid("reader@vps"), scopes: new Set(["read"]) };
const other: Caller = { ...humanCaller, instance: iid("other@mac") };

const harness = (store: FakeWorkspaceStore = makeFakeWorkspaceStore(), override: Partial<WorkspaceStoreShape> = {}) => {
  const bus = makeFakeEventBus();
  const layer = Layer.mergeAll(
    makeFakeBoardStore().layer,
    makeFakeCapture().layer,
    bus.layer,
    makeFakeAuthStore().layer,
    Layer.succeed(WorkspaceStore, { ...store.shape, ...override }),
  );
  return { ...runWorkspace(layer), store, bus };
};

const write = (h: DeskApiHandlers, id: string, caller: Caller = agentCaller) =>
  h.putCard(cid(id), { kind: "md", content: `# ${id}`, baseVersion: null, idempotencyKey: `k-${id}` }, caller);

const note = (h: DeskApiHandlers) =>
  h.createMark(
    { text: "n", target: { cardId: null, x: 0, y: 0, w: 0, h: 0 }, anchor: { x: 0, y: 0 }, strokes: [], shapes: [] },
    humanCaller,
  );

const retryFlow = async (workspace: WorkspaceHandlers) => {
  await workspace.createProject({ name: "Auth" }, humanCaller);
  return workspace.createBoard({ projectId: pid("auth"), name: "Retry flow" }, humanCaller);
};

const nextEvent = async (iterator: AsyncIterator<DeskEvent>): Promise<DeskEvent> => (await iterator.next()).value;

const hexSheet = Buffer.from("RIFF\x0c\0\0\0WEBPVP8 " + "\0".repeat(4));
const hexRequest = {
  id: "note",
  boardName: "Main",
  generation: null,
  notes: ["Move"],
  transcript: "Move",
  contentType: "image/webp" as const,
  dataBase64: hexSheet.toString("base64"),
};

describe("control/workspace", () => {
  it("rejects non-human Hex submissions and damaged sheets before creating a review", async () => {
    const { workspace, bus } = harness();
    await expect(workspace.submitHex(DEFAULT_BOARD_ID, hexRequest, agentCaller)).rejects.toMatchObject({
      message: "Only humans may submit Hex feedback.",
    });
    for (const dataBase64 of ["!", "aGVsbG8="]) {
      await expect(
        workspace.submitHex(DEFAULT_BOARD_ID, { ...hexRequest, dataBase64 }, humanCaller),
      ).rejects.toMatchObject({
        message: "invalid Hex contact sheet",
      });
    }
    await expect(
      workspace.submitHex(DEFAULT_BOARD_ID, { ...hexRequest, boardName: "Stale" }, humanCaller),
    ).rejects.toMatchObject({ message: "Hex Board changed or ambiguous" });
    expect(await workspace.openAsset(assetAddress(hexSheet, "webp").name)).toBeNull();
    expect(bus.log).toEqual([]);
  });
  it("drops a revoked agent's reservations on every board and tells open browsers", async () => {
    const { workspace, store, bus } = harness();
    await retryFlow(workspace);
    bus.log.length = 0;
    await workspace.dropWebhooks(agentCaller.instance);
    expect(store.droppedReservations).toEqual([["codex@vps-1", ["main", "retry-flow"]]]);
    expect(bus.log).toMatchObject([{ seq: 0, type: "reservation.updated", instance: "codex@vps-1", cardId: null }]);
  });

  it("serves board main from the runtime store and lists the seeded workspace", async () => {
    const { workspace } = harness();
    await write(workspace.main, "a");
    expect(await workspace.board(DEFAULT_BOARD_ID)).toBe(workspace.main);
    expect(await workspace.view(reader)).toEqual({
      projects: [{ id: "default", name: "Default", createdAt: "2026-01-15T10:00:00.000Z" }],
      boards: [expect.objectContaining({ id: "main", cardCount: 1, openMarks: 0, settled: false })],
      palette: "night",
    });
    await expect(workspace.view({ ...reader, scopes: new Set() })).rejects.toMatchObject({ _tag: "ForbiddenError" });
  });

  it("creates projects and boards whose cards stay separate from main", async () => {
    const { workspace, store } = harness();
    const project = await workspace.createProject({ name: "Auth" }, agentCaller);
    expect(project).toEqual({ id: "auth", name: "Auth", createdAt: expect.any(String) });
    const created = await workspace.createBoard({ projectId: project.id, name: "Retry flow" }, agentCaller);
    expect(created).toMatchObject({ id: "retry-flow", projectId: "auth", settled: false, cardCount: 0 });
    expect(store.opened).toEqual(["retry-flow"]);
    const board = await workspace.board(created.id);
    await write(board, "plan");
    await note(board);
    expect((await workspace.main.snapshot({}, reader)).cards).toEqual([]);
    expect((await workspace.view(reader)).boards).toEqual([
      expect.objectContaining({ id: "main", cardCount: 0, openMarks: 0 }),
      expect.objectContaining({ id: "retry-flow", cardCount: 1, openMarks: 1 }),
    ]);
    expect(store.registry().boards.map((b) => b.id)).toEqual(["main", "retry-flow"]);
    expect(store.registry().projects.map((p) => p.id)).toEqual(["default", "auth"]);
    await workspace.board(created.id);
    expect(store.opened).toEqual(["retry-flow"]);
  });

  it("derives free ids, honours explicit ids, and rejects duplicates and unknown projects", async () => {
    const { workspace } = harness();
    expect((await workspace.createProject({ name: "Default" }, humanCaller)).id).toBe("default-2");
    expect((await workspace.createProject({ name: "X", id: pid("custom") }, humanCaller)).id).toBe("custom");
    await expect(workspace.createProject({ name: "X", id: pid("custom") }, humanCaller)).rejects.toMatchObject({
      _tag: "ConflictError",
      message: "Project custom already exists",
    });
    expect((await workspace.createBoard({ projectId: pid("custom"), name: "Main" }, humanCaller)).id).toBe("main-2");
    const explicit = { projectId: pid("custom"), name: "B", id: bid("bee") };
    expect((await workspace.createBoard(explicit, humanCaller)).id).toBe("bee");
    await expect(workspace.createBoard(explicit, humanCaller)).rejects.toMatchObject({ _tag: "ConflictError" });
    await expect(workspace.createBoard({ projectId: pid("nope"), name: "B" }, humanCaller)).rejects.toMatchObject({
      _tag: "NotFoundError",
      message: "Project nope not found. Call list_projects for valid ids.",
    });
    for (const attempt of [
      workspace.createProject({ name: "X" }, reader),
      workspace.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "X" }, reader),
      workspace.updateProject(DEFAULT_PROJECT_ID, { name: "X" }, reader),
      workspace.updateBoard(DEFAULT_BOARD_ID, { settled: true }, reader),
    ]) {
      await expect(attempt).rejects.toMatchObject({ _tag: "ForbiddenError" });
    }
  });

  it("renames projects and settles, reopens, renames, and moves boards", async () => {
    const { workspace, store } = harness();
    const board = await retryFlow(workspace);
    expect(await workspace.updateProject(pid("auth"), { name: "Auth v2" }, agentCaller)).toMatchObject({
      id: "auth",
      name: "Auth v2",
    });
    expect(store.registry().projects[1]?.name).toBe("Auth v2");
    await expect(workspace.updateProject(pid("nope"), { name: "X" }, agentCaller)).rejects.toMatchObject({
      _tag: "NotFoundError",
    });
    const settled = await workspace.updateBoard(board.id, { settled: true }, agentCaller);
    expect(settled).toMatchObject({ settled: true, settledAt: expect.any(String) });
    expect(store.registry().boards[1]).toMatchObject({ settled: true });
    expect(await workspace.updateBoard(board.id, { settled: false }, agentCaller)).toMatchObject({
      settled: false,
      settledAt: null,
    });
    expect(
      await workspace.updateBoard(board.id, { name: "Renamed", projectId: DEFAULT_PROJECT_ID }, agentCaller),
    ).toMatchObject({ name: "Renamed", projectId: "default" });
    await expect(workspace.updateBoard(board.id, { projectId: pid("nope") }, agentCaller)).rejects.toMatchObject({
      _tag: "NotFoundError",
    });
    await expect(workspace.updateBoard(bid("nope"), { settled: true }, agentCaller)).rejects.toMatchObject({
      _tag: "NotFoundError",
      message: "Board nope not found. Call list_projects for valid ids.",
    });
  });

  it("deletes boards for humans only, never main, and closes and drops their storage", async () => {
    const { workspace, store } = harness();
    const board = await retryFlow(workspace);
    await expect(workspace.deleteBoard(board.id, agentCaller)).rejects.toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may delete boards.",
    });
    await expect(workspace.deleteBoard(DEFAULT_BOARD_ID, humanCaller)).rejects.toMatchObject({
      _tag: "BadRequestError",
      message: "Board main cannot be deleted.",
    });
    await expect(workspace.deleteBoard(bid("nope"), humanCaller)).rejects.toMatchObject({ _tag: "NotFoundError" });
    expect(await workspace.deleteBoard(board.id, humanCaller)).toEqual({ deleted: true });
    expect(store.closed).toEqual(["retry-flow"]);
    expect(store.dropped).toEqual(["retry-flow"]);
    expect(store.registry().boards.map((b) => b.id)).toEqual(["main"]);
    await expect(workspace.board(board.id)).rejects.toMatchObject({ _tag: "NotFoundError" });
  });

  it.each(["board", "project"])(
    "keeps a %s whose storage can't be removed, so the delete can be retried",
    async (kind) => {
      const store = makeFakeWorkspaceStore();
      let busy = true;
      const { workspace } = harness(store, {
        dropBoard: (id) =>
          busy ? Effect.fail(new InternalError({ message: "disk is busy", cause: null })) : store.shape.dropBoard(id),
      });
      const board = await retryFlow(workspace);
      const remove = () =>
        kind === "board"
          ? workspace.deleteBoard(board.id, humanCaller)
          : workspace.deleteProject(pid("auth"), humanCaller);
      await expect(remove()).rejects.toMatchObject({ message: "disk is busy" });
      expect(store.registry()).toMatchObject({
        projects: [{ id: "default" }, { id: "auth" }],
        boards: [{ id: "main" }, { id: "retry-flow" }],
      });
      busy = false;
      expect(await remove()).toEqual({ deleted: true });
      expect(store.dropped).toEqual(["retry-flow"]);
      expect(store.registry().boards.map((b) => b.id)).toEqual(["main"]);
    },
  );

  it("drops a board that was never opened without closing anything", async () => {
    const { workspace, store } = harness();
    await retryFlow(workspace);
    const fresh = harness(store);
    expect(await fresh.workspace.deleteBoard(bid("retry-flow"), humanCaller)).toEqual({ deleted: true });
    expect(store.closed).toEqual([]);
    expect(store.dropped).toEqual(["retry-flow"]);
  });

  it("deletes projects with their boards, but never default or the project holding main", async () => {
    const { workspace, store } = harness();
    await retryFlow(workspace);
    await workspace.createBoard({ projectId: pid("auth"), name: "Second" }, humanCaller);
    await workspace.createProject({ name: "Keep" }, humanCaller);
    await expect(workspace.deleteProject(pid("auth"), agentCaller)).rejects.toMatchObject({
      _tag: "ForbiddenError",
      message: "Only humans may delete projects.",
    });
    await expect(workspace.deleteProject(DEFAULT_PROJECT_ID, humanCaller)).rejects.toMatchObject({
      _tag: "BadRequestError",
      message: "Project default cannot be deleted.",
    });
    await expect(workspace.deleteProject(pid("nope"), humanCaller)).rejects.toMatchObject({ _tag: "NotFoundError" });
    await workspace.updateBoard(DEFAULT_BOARD_ID, { projectId: pid("keep") }, humanCaller);
    await expect(workspace.deleteProject(pid("keep"), humanCaller)).rejects.toMatchObject({
      _tag: "BadRequestError",
      message: "Project keep holds board main; move it to another project first.",
    });
    expect(await workspace.deleteProject(pid("auth"), humanCaller)).toEqual({ deleted: true });
    expect(store.dropped).toEqual(["retry-flow", "second"]);
    expect(store.registry()).toMatchObject({
      projects: [{ id: "default" }, { id: "keep" }],
      boards: [{ id: "main", projectId: "keep" }],
    });
  });

  it("signals workspace.updated on every board stream after workspace and count-changing writes", async () => {
    const { workspace } = harness();
    const board = await workspace.board((await retryFlow(workspace)).id);
    const events = workspace.main.subscribeEvents(0, reader)[Symbol.asyncIterator]();
    const sentinel = async (): Promise<void> => {
      await workspace.updateProject(pid("auth"), { name: "Auth" }, other);
      expect(await nextEvent(events)).toMatchObject({ type: "workspace.updated", instance: "other@mac" });
    };
    await write(workspace.main, "home");
    expect(await nextEvent(events)).toMatchObject({ type: "card.written", cardId: "home" });
    await workspace.createProject({ name: "P" }, agentCaller);
    expect(await nextEvent(events)).toEqual({
      seq: 0,
      type: "workspace.updated",
      instance: "codex@vps-1",
      at: expect.any(String),
      cardId: null,
      markId: null,
    });
    await write(board, "a");
    expect(await nextEvent(events)).toMatchObject({
      type: "workspace.updated",
      instance: "codex@vps-1",
      authorKind: "agent",
      marksOnly: false,
      boardId: "retry-flow",
    });
    const mark = await note(board);
    expect(await nextEvent(events)).toMatchObject({
      type: "workspace.updated",
      instance: "tri@mac",
      authorKind: "human",
      marksOnly: true,
      boardId: "retry-flow",
    });
    await board.patchCardFrame(cid("a"), { x: 5 }, agentCaller);
    await board.updateMark(mark.id, { text: "edited" }, humanCaller);
    await sentinel();
    await board.submitFeedback({}, humanCaller);
    expect(await nextEvent(events)).toMatchObject({
      type: "workspace.updated",
      authorKind: "human",
      marksOnly: true,
      boardId: "retry-flow",
    });
    await board.resolveMark(mark.id, humanCaller);
    expect(await nextEvent(events)).toMatchObject({ type: "workspace.updated", instance: "tri@mac" });
    const [snapshot] = await board.boardHistory({ limit: 1 }, humanCaller);
    await board.restoreBoard({ targetSha: snapshot?.sha ?? "" }, humanCaller);
    expect(await nextEvent(events)).toMatchObject({ type: "workspace.updated", instance: "tri@mac" });
    await board.deleteCard(cid("a"), humanCaller);
    expect(await nextEvent(events)).toMatchObject({ type: "workspace.updated", instance: "tri@mac" });
    await write(workspace.main, "later");
    expect([await nextEvent(events), await nextEvent(events)]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "card.written", cardId: "later" }),
        expect.objectContaining({ type: "workspace.updated", authorKind: "agent", boardId: "main" }),
      ]),
    );
    await events.return?.();
  });

  it("feeds the newest cards across active boards only, for readers", async () => {
    const { workspace } = harness();
    const created = await retryFlow(workspace);
    const board = await workspace.board(created.id);
    await write(workspace.main, "home");
    await write(board, "plan");
    const settledBoard = await workspace.createBoard({ projectId: pid("auth"), name: "Old" }, humanCaller);
    await write(await workspace.board(settledBoard.id), "stale");
    await workspace.updateBoard(settledBoard.id, { settled: true }, humanCaller);
    const feed = await workspace.feed({}, reader);
    expect(feed.items.map((item) => [item.boardId, item.cardId])).toEqual(
      expect.arrayContaining([
        ["main", "home"],
        ["retry-flow", "plan"],
      ]),
    );
    expect(feed.items).toHaveLength(2);
    expect(feed.items.find((item) => item.cardId === "plan")).toMatchObject({
      projectId: "auth",
      boardName: "Retry flow",
      kind: "md",
      title: "plan",
    });
    expect((await workspace.feed({ limit: 1 }, reader)).items).toHaveLength(1);
    const blind: Caller = { ...reader, scopes: new Set() };
    await expect(workspace.feed({}, blind)).rejects.toMatchObject({ _tag: "ForbiddenError" });
  });

  it("ends a board's stream when its own event stream ends", async () => {
    const store = makeFakeWorkspaceStore();
    const finite = makeFakeEventBus().shape;
    store.boards.set("retry-flow", {
      store: makeFakeBoardStore().shape,
      bus: { ...finite, subscribe: () => Stream.make(makeEvent(1)) },
    });
    const { workspace } = harness(store);
    const board = await workspace.board((await retryFlow(workspace)).id);
    const seen: Array<DeskEvent> = [];
    for await (const event of board.subscribeEvents(0, reader)) seen.push(event);
    expect(seen).toEqual([makeEvent(1)]);
  });

  it("closes a board's scope when opening it fails, and every open board when the workspace scope closes", async () => {
    const failed: Array<string> = [];
    const { workspace, store } = harness(makeFakeWorkspaceStore(), {
      openBoard: (id) =>
        Effect.andThen(
          Effect.addFinalizer(() => Effect.sync(() => failed.push(id))),
          Effect.fail(new InternalError({ message: "disk full", cause: null })),
        ),
    });
    await workspace.createProject({ name: "Auth" }, humanCaller);
    await expect(
      workspace.createBoard({ projectId: pid("auth"), name: "Retry flow" }, humanCaller),
    ).rejects.toMatchObject({ _tag: "InternalError" });
    expect(failed).toEqual(["retry-flow"]);
    const ok = harness(store);
    await ok.workspace.board(bid("retry-flow"));
    await Effect.runPromise(Scope.close(ok.scope, Exit.void));
    expect(store.closed).toEqual(["retry-flow"]);
  });

  it("keeps changes another process saved to the same workspace", async () => {
    const store = makeFakeWorkspaceStore();
    const server = harness(store).workspace;
    const stdio = harness(store).workspace;
    const create = (workspace: typeof server) =>
      workspace.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "Plan" }, humanCaller);
    const ids = [(await create(server)).id, (await create(stdio)).id];
    expect(ids).toEqual(["plan", "plan-2"]);
    await server.createProject({ name: "Auth" }, humanCaller);
    await stdio.updateBoard(bid("plan-2"), { projectId: pid("auth") }, humanCaller);
    await stdio.updateProject(pid("auth"), { name: "Login" }, humanCaller);
    await stdio.main.setPalette({ palette: "black" }, humanCaller);
    await server.deleteBoard(bid("plan"), humanCaller);
    const { projects, boards, palette } = store.registry();
    expect(projects.map((p) => p.name)).toEqual([expect.any(String), "Login"]);
    expect(boards.map((b) => b.id)).toEqual(["main", "plan-2"]);
    expect(palette).toBe("black");
    await server.deleteProject(pid("auth"), humanCaller);
    expect(store.registry().boards.map((b) => b.id)).toEqual(["main"]);
    expect(store.dropped).toEqual(["plan", "plan-2"]);
  });

  it.each([
    ["view", async (workspace: WorkspaceHandlers) => (await workspace.view(reader)).boards],
    ["feed", async (workspace: WorkspaceHandlers) => (await workspace.feed({}, reader)).items],
  ])("leaves a board out of the %s only when it is deleted during the read", async (_, read) => {
    const store = makeFakeWorkspaceStore();
    const { id } = await retryFlow(harness(store).workspace);
    const { workspace } = harness(store);
    await write(workspace.main, "kept");
    let isDeleting = false;
    const snapshot = Effect.fn(function* () {
      if (isDeleting) yield* Effect.promise(() => workspace.deleteBoard(id, humanCaller));
      return yield* new InternalError({ message: "cannot read board", cause: null });
    });
    store.boards.set(id, { store: { ...makeFakeBoardStore().shape, snapshot }, bus: makeFakeEventBus().shape });
    await expect(read(workspace)).rejects.toMatchObject({ message: "cannot read board" });
    isDeleting = true;
    expect(await read(workspace)).toHaveLength(1);
  });

  it("keeps the registry unchanged when persisting fails", async () => {
    const { workspace } = harness(makeFakeWorkspaceStore(), {
      update: () => Effect.fail(new InternalError({ message: "read-only", cause: null })),
    });
    await expect(workspace.createProject({ name: "Auth" }, humanCaller)).rejects.toMatchObject({
      _tag: "InternalError",
    });
    expect((await workspace.view(reader)).projects.map((p) => p.id)).toEqual(["default"]);
  });

  it("persists palette changes across the workspace, new boards, restarts, and project deletes", async () => {
    const mainGit = makeFakeBoardStore({ palette: "peach" });
    const store = makeFakeWorkspaceStore();
    const makeLayer = () =>
      Layer.mergeAll(
        mainGit.layer,
        makeFakeCapture().layer,
        makeFakeEventBus().layer,
        makeFakeAuthStore().layer,
        Layer.succeed(WorkspaceStore, store.shape),
      );
    const { workspace } = runWorkspace(makeLayer());
    expect((await workspace.view(reader)).palette).toBe("peach");
    const first = await workspace.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "First" }, humanCaller);
    expect((await (await workspace.board(first.id)).snapshot({}, reader)).palette).toBe("peach");
    await expect(workspace.main.setPalette({ palette: "light" }, agentCaller)).rejects.toMatchObject({
      _tag: "ForbiddenError",
    });
    expect(store.registry().palette).toBeUndefined();
    const firstBoard = await workspace.board(first.id);
    await firstBoard.setPalette({ palette: "black" }, humanCaller);
    expect(store.registry().palette).toBe("black");
    expect((await workspace.view(reader)).palette).toBe("black");
    expect((await workspace.main.snapshot({}, reader)).palette).toBe("black");
    const proj = await workspace.createProject({ name: "Temp" }, humanCaller);
    await workspace.deleteProject(proj.id, humanCaller);
    expect(store.registry().palette).toBe("black");
    const restarted = runWorkspace(makeLayer()).workspace;
    const second = await restarted.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "Second" }, agentCaller);
    expect((await (await restarted.board(second.id)).snapshot({}, reader)).palette).toBe("black");
    expect((await restarted.view(reader)).palette).toBe("black");
  });

  it("preserves snapshot object identity across repeated reads with and without a palette override", async () => {
    const mainGit = makeFakeBoardStore({ palette: "peach" });
    const store = makeFakeWorkspaceStore();
    const layer = Layer.mergeAll(
      mainGit.layer,
      makeFakeCapture().layer,
      makeFakeEventBus().layer,
      makeFakeAuthStore().layer,
      Layer.succeed(WorkspaceStore, store.shape),
    );
    const { workspace } = runWorkspace(layer);
    const rawMain = await Effect.runPromise(mainGit.shape.snapshot());
    const initialA = await workspace.main.snapshot({}, reader);
    const initialB = await workspace.main.snapshot({}, reader);
    expect(initialA).toBe(initialB);
    expect(initialA).toBe(boardListView(rawMain));
    const first = await workspace.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "First" }, humanCaller);
    const firstBoard = await workspace.board(first.id);
    await firstBoard.setPalette({ palette: "black" }, humanCaller);
    const firstPorts = store.boards.get(first.id);
    if (firstPorts === undefined) throw new Error("expected board ports");
    const rawFirst = await Effect.runPromise(firstPorts.store.snapshot());
    expect(await firstBoard.snapshot({}, reader)).toBe(boardListView(rawFirst));
    const overA = await workspace.main.snapshot({}, reader);
    const overB = await workspace.main.snapshot({}, reader);
    expect(overA.palette).toBe("black");
    expect(overA).toBe(overB);
    await firstBoard.setPalette({ palette: "light" }, humanCaller);
    const overC = await workspace.main.snapshot({}, reader);
    const overD = await workspace.main.snapshot({}, reader);
    expect(overC.palette).toBe("light");
    expect(overC).not.toBe(overA);
    expect(overC).toBe(overD);
  });

  it("taps every published board event with its board id, and a throwing tap never fails the write", async () => {
    const seen: Array<readonly [string, string]> = [];
    const layer = Layer.mergeAll(
      makeFakeBoardStore().layer,
      makeFakeCapture().layer,
      makeFakeEventBus().layer,
      makeFakeAuthStore().layer,
      makeFakeWorkspaceStore().layer,
    );
    const { workspace } = runWorkspace(layer, () => 0, {
      onEvent: (event, boardId) => {
        seen.push([event.type, boardId]);
        if (event.cardId === cid("boom")) throw new Error("tap failed");
      },
    });
    await write(workspace.main, "a");
    const board = await retryFlow(workspace);
    await write(await workspace.board(board.id), "b");
    await write(workspace.main, "boom");
    expect(seen).toEqual([
      ["card.written", "main"],
      ["card.written", "retry-flow"],
      ["card.written", "main"],
    ]);
    expect(await workspace.main.getCard(cid("boom"), {}, humanCaller)).not.toBeNull();
  });
});

describe("control/workspace assets", () => {
  const upload = (workspace: WorkspaceHandlers, text: string) =>
    workspace.uploadAsset({ contentType: "text/plain", bytes: Buffer.from(text) }, agentCaller);

  it("keeps assets that a card on any board references when an upload has to evict", async () => {
    const assets = makeFakeAssetStore();
    const layer = Layer.mergeAll(
      makeFakeBoardStore().layer,
      makeFakeCapture().layer,
      makeFakeEventBus().layer,
      makeFakeAuthStore().layer,
      makeFakeWorkspaceStore().layer,
    );
    const { workspace } = runWorkspace(layer, () => 0, { layer: assets.layer, budgetBytes: 8 });
    const kept = await upload(workspace, "keep");
    const board = await workspace.board((await retryFlow(workspace)).id);
    await board.putCard(
      cid("shot"),
      { kind: "md", content: `![shot](${kept.url})`, baseVersion: null, idempotencyKey: "k-shot" },
      agentCaller,
    );
    const dropped = await upload(workspace, "drop");
    expect(await workspace.readAsset(dropped.url.slice(3))).toEqual(Buffer.from("drop"));
    await upload(workspace, "next");
    expect([...assets.files.keys()].toSorted()).toEqual([kept.url.slice(3), expect.any(String)].toSorted());
    expect(await workspace.readAsset(dropped.url.slice(3))).toBeNull();
    expect(await workspace.readAsset(kept.url.slice(3))).toEqual(Buffer.from("keep"));
  });

  it("defaults to the 512 MiB workspace budget", async () => {
    const assets = makeFakeAssetStore([["big.png", Buffer.from("big"), 1, 512 * 1024 * 1024 - 4]]);
    const layer = Layer.mergeAll(
      makeFakeBoardStore().layer,
      makeFakeCapture().layer,
      makeFakeEventBus().layer,
      makeFakeAuthStore().layer,
      makeFakeWorkspaceStore().layer,
    );
    const { workspace } = runWorkspace(layer, () => 0, { layer: assets.layer });
    await upload(workspace, "fits");
    expect(assets.files.has("big.png")).toBe(true);
    await upload(workspace, "over");
    expect(assets.files.has("big.png")).toBe(false);
  });

  it("does not block board lookups, view, or feed behind an in-flight asset upload", async () => {
    let releaseWrite!: () => void;
    const baseAssets = makeFakeAssetStore();
    const slowAssetLayer = Layer.succeed(AssetStore, {
      ...baseAssets.shape,
      write: (name, bytes) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              releaseWrite = () => {
                Effect.runSync(baseAssets.shape.write(name, bytes));
                resolve();
              };
            }),
        ),
    });
    const layer = Layer.mergeAll(
      makeFakeBoardStore().layer,
      makeFakeCapture().layer,
      makeFakeEventBus().layer,
      makeFakeAuthStore().layer,
      makeFakeWorkspaceStore().layer,
    );
    const { workspace } = runWorkspace(layer, () => 0, { layer: slowAssetLayer });
    const created = await retryFlow(workspace);
    const order: Array<string> = [];
    const uploading = workspace
      .uploadAsset({ contentType: "text/plain", bytes: Buffer.from("large-payload") }, agentCaller)
      .then(() => order.push("upload"));

    await workspace.board(created.id);
    order.push("board");
    expect((await workspace.view(reader)).boards).toHaveLength(2);
    order.push("view");
    expect((await workspace.feed({}, reader)).items).toEqual([]);
    order.push("feed");

    releaseWrite();
    await uploading;
    expect(order).toEqual(["board", "view", "feed", "upload"]);
    expect(await workspace.openAsset("missing.png")).toBeNull();

    const pending = workspace.submitHex(DEFAULT_BOARD_ID, hexRequest, humanCaller);
    await workspace.updateBoard(DEFAULT_BOARD_ID, { settled: true }, humanCaller);
    releaseWrite();
    await expect(pending).rejects.toMatchObject({ message: "Hex Board changed or ambiguous" });
  });

  it("memoizes view() and feed() via boardVersions probes and bounds feed limit cache to 16", async () => {
    let mainSnapshots = 0;
    const baseMain = makeFakeBoardStore();
    const countedMain = {
      ...baseMain.shape,
      snapshot: () =>
        Effect.suspend(() => {
          mainSnapshots += 1;
          return baseMain.shape.snapshot();
        }),
    };
    let probeCalls = 0;
    const ws = makeFakeWorkspaceStore();
    const probedWorkspace = {
      ...ws.shape,
      boardVersions: (ids: ReadonlyArray<typeof DEFAULT_BOARD_ID>) =>
        Effect.gen(function* () {
          probeCalls += 1;
          const out = new Map<typeof DEFAULT_BOARD_ID, { readonly seq: number; readonly head: string | null }>();
          for (const id of ids) {
            const store = id === DEFAULT_BOARD_ID ? baseMain.shape : ws.boards.get(id)?.store;
            if (store === undefined) continue;
            const snap = yield* store.snapshot();
            out.set(id, { seq: snap.seq, head: snap.head });
          }
          return out;
        }),
    };
    const layer = Layer.mergeAll(
      Layer.succeed(BoardStore, countedMain),
      makeFakeCapture().layer,
      makeFakeEventBus().layer,
      makeFakeAuthStore().layer,
      Layer.succeed(WorkspaceStore, probedWorkspace),
    );
    const { workspace } = runWorkspace(layer);

    const v1 = await workspace.view(reader);
    const snapCountAfterFirst = mainSnapshots;
    const v2 = await workspace.view(reader);
    expect(v2).toBe(v1);
    expect(mainSnapshots).toBe(snapCountAfterFirst);

    const f1 = await workspace.feed({}, reader);
    const f2 = await workspace.feed({}, reader);
    expect(f2).toBe(f1);
    expect(mainSnapshots).toBe(snapCountAfterFirst);

    await write(workspace.main, "c1");
    const v3 = await workspace.view(reader);
    expect(v3).not.toBe(v1);
    expect(v3.boards[0]?.cardCount).toBe(1);
    const f3 = await workspace.feed({ limit: 1 }, reader);
    expect(f3).not.toBe(f1);

    await workspace.main.setPalette({ palette: "light" }, humanCaller);
    const v4 = await workspace.view(reader);
    expect(v4.palette).toBe("light");
    expect(v4).not.toBe(v3);

    const cachedLimits = await Promise.all(
      Array.from({ length: 16 }, (_, i) => workspace.feed({ limit: i + 1 }, reader)),
    );
    expect(await workspace.feed({ limit: 16 }, reader)).toBe(cachedLimits[15]);
    const extraA = await workspace.feed({ limit: 17 }, reader);
    const extraB = await workspace.feed({ limit: 17 }, reader);
    expect(extraB).not.toBe(extraA);

    await expect(workspace.feed({ cursor: "not-valid" }, reader)).rejects.toMatchObject({
      _tag: "BadRequestError",
      message: "invalid pagination cursor",
    });

    const b = await workspace.createBoard({ projectId: DEFAULT_PROJECT_ID, name: "Temp" }, humanCaller);
    const vWithB = await workspace.view(reader);
    expect(vWithB.boards).toHaveLength(2);
    await (
      await workspace.board(b.id)
    ).putCard(
      cid("temp-card"),
      { kind: "md", title: "Old Title", content: "# same", baseVersion: null, idempotencyKey: "k-old" },
      agentCaller,
    );
    const vTempCard = await workspace.view(reader);
    expect(vTempCard.boards.find((x) => x.id === b.id)?.cardCount).toBe(1);
    await workspace.deleteBoard(b.id, humanCaller);
    const vAfterDel = await workspace.view(reader);
    expect(vAfterDel.boards).toHaveLength(1);
    const recreated = await workspace.createBoard(
      { projectId: DEFAULT_PROJECT_ID, name: "Temp", id: b.id },
      humanCaller,
    );
    expect(recreated.cardCount).toBe(0);
    await (
      await workspace.board(b.id)
    ).putCard(
      cid("temp-card"),
      { kind: "md", title: "New Title", content: "# same", baseVersion: null, idempotencyKey: "k-new" },
      agentCaller,
    );
    const recreatedFeed = await workspace.feed({}, reader);
    expect(recreatedFeed.items.find((item) => item.boardId === b.id)?.title).toBe("New Title");
    await workspace.deleteBoard(b.id, humanCaller);
    await workspace.updateBoard(DEFAULT_BOARD_ID, { settled: true }, humanCaller);
    const probesBeforeEmpty = probeCalls;
    expect((await workspace.feed({}, reader)).items).toEqual([]);
    expect(probeCalls).toBe(probesBeforeEmpty);
  });
});
