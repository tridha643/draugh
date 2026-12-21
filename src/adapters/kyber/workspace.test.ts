import { sql } from "../../../test/board-store.ts";
import { boardKey } from "./database.ts";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { bid, cid, iid, recordingFetch, webhookReg } from "../../../test/fakes.ts";
import { seedRegistry, type WorkspaceRegistry } from "../../domain/workspace.ts";
import { makeWorkspaceStore } from "./workspace.ts";

const dirs: string[] = [];
const tempBoard = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-workspace-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
const failing: typeof fetch = () => Promise.reject(new Error("offline"));
const NO_HOSTS: ReadonlySet<string> = new Set();

describe("adapters/kyber/workspace", () => {
  it("seeds Postgres on first read and round-trips atomic writes", async () => {
    const dir = join(tempBoard(), "nested", ".board");
    const store = makeWorkspaceStore({ sql, boardDir: dir, fetchImpl: failing, allowedWebhookHosts: NO_HOSTS });
    const seeded = await run(store.read());
    expect(seeded).toEqual(seedRegistry(seeded.projects[0]?.createdAt ?? ""));
    expect(existsSync(join(dir, "workspace.json"))).toBe(false);
    const next = { ...seeded, projects: [...seeded.projects, { ...seeded.projects[0]!, name: "Renamed" }] };
    expect(await run(store.update(() => Effect.succeed([next, "renamed"])))).toEqual([next, "renamed"]);
    expect(await run(Effect.flip(store.update(() => Effect.fail("refused"))))).toBe("refused");
    expect(await run(store.read())).toEqual(next);
  });

  it("locks the stored registry while a change is made", async () => {
    const dir = tempBoard();
    const store = makeWorkspaceStore({ sql, boardDir: dir, fetchImpl: failing, allowedWebhookHosts: NO_HOSTS });
    const seeded = await run(store.read());
    const unlocked = () =>
      sql`select 1 from draugh_workspaces where workspace=${boardKey(dir)} for update skip locked`.then(
        (r) => r.length,
      );
    expect(await unlocked()).toBe(1);
    const change = (latest: WorkspaceRegistry) =>
      Effect.map(Effect.promise(unlocked), (free) => [latest, free] as const);
    expect(await run(store.update(change))).toEqual([seeded, 0]);
  });

  it("fails with InternalError on unreadable or unwritable registries", async () => {
    const dir = tempBoard();
    writeFileSync(join(dir, "workspace.json"), "{nope");
    const store = makeWorkspaceStore({ sql, boardDir: dir, fetchImpl: failing, allowedWebhookHosts: NO_HOSTS });
    expect(await run(Effect.flip(store.read()))).toMatchObject({ message: "cannot read workspace registry" });
    const closed = await import("./database.ts").then((db) =>
      db.connectDatabase(process.env["DRAUGH_TEST_DATABASE_URL"]),
    );
    await closed.end();
    const missing = makeWorkspaceStore({
      sql: closed,
      boardDir: dir,
      fetchImpl: failing,
      allowedWebhookHosts: NO_HOSTS,
    });
    expect(await run(Effect.flip(missing.update((latest) => Effect.succeed([latest, null]))))).toMatchObject({
      message: "cannot write workspace registry",
    });
  });
  it("opens each board as its own database state and event log under boards/<id>, then drops it", async () => {
    const dir = tempBoard();
    const recorder = recordingFetch();
    const store = makeWorkspaceStore({
      sql,
      boardDir: dir,
      fetchImpl: recorder.fetchImpl,
      allowedWebhookHosts: new Set(["hooks.grok.example", "127.0.0.1"]),
      blockedWebhookPorts: new Set([5050]),
      lookupIp: async () => ["93.184.216.34"],
    });
    const scope = await run(Scope.make());
    const ports = await run(Scope.provide(scope)(store.openBoard(bid("retry-flow"), "peach")));
    expect(
      (await run(Effect.flip(ports.bus.registerWebhook(webhookReg("http://127.0.0.1:5050/self"), iid("codex@vps-1")))))
        ._tag,
    ).toBe("BadRequestError");
    const boardDir = join(dir, "boards", "retry-flow");
    expect(existsSync(join(boardDir, ".git"))).toBe(false);
    expect((await run(ports.store.snapshot())).palette).toBe("peach");
    await run(
      ports.store.commitCard({
        id: cid("plan"),
        kind: "md",
        title: "Plan",
        content: "# plan",
        baseVersion: null,
        frame: undefined,
        edges: undefined,
        message: "plan",
        author: iid("codex@vps-1"),
        idempotencyKey: "k",
      }),
    );
    await run(
      ports.bus.registerWebhook(
        webhookReg("https://hooks.grok.example/r", { events: ["card.written"], format: "grok-routine" }),
        iid("codex@vps-1"),
      ),
    );
    const posted = recorder.next();
    await run(
      ports.bus.publish({
        seq: 1,
        type: "card.written",
        instance: iid("codex@vps-1"),
        at: "",
        cardId: null,
        markId: null,
      }),
    );
    const delivery = await posted;
    expect(delivery.url).toBe("https://hooks.grok.example/r");
    expect(JSON.parse(delivery.body)).toMatchObject({ event: "card.written", boardId: "retry-flow" });
    await run(Scope.close(scope, Exit.void));
    expect((await run(ports.store.getCard(cid("plan"))))?.content).toBe("# plan");
    expect((await run(ports.bus.replay(0))).events[0]?.type).toBe("card.written");
    expect(existsSync(join(dir, "board.json"))).toBe(false);
    await run(store.dropBoard(bid("retry-flow")));
    expect(existsSync(boardDir)).toBe(false);
    for (const table of [
      "draugh_boards",
      "draugh_bodies",
      "draugh_history",
      "draugh_events",
      "draugh_cards",
      "draugh_edges",
      "draugh_marks",
      "draugh_canvas_shapes",
      "draugh_canvas_frames",
      "draugh_agent_primitives",
      "draugh_idempotency",
    ]) {
      expect(await sql`select board from ${sql(table)} where board=${boardKey(boardDir)}`).toHaveLength(0);
    }
    await run(store.dropBoard(bid("retry-flow")));
  });

  it("refuses writes from a deleted board's old store once the ID is used again", async () => {
    const store = makeWorkspaceStore({ sql, boardDir: tempBoard(), fetchImpl: failing, allowedWebhookHosts: NO_HOSTS });
    const open = async () => {
      const scope = await run(Scope.make());
      const { store: board } = await run(Scope.provide(scope)(store.openBoard(bid("plans"))));
      return { board, close: () => run(Scope.close(scope, Exit.void)) };
    };
    const old = await open();
    await old.close();
    await run(store.dropBoard(bid("plans")));
    const fresh = await open();
    const refused = { _tag: "InternalError", cause: { message: "Board closed" } };
    expect(await run(Effect.flip(old.board.setPalette("peach", iid("tri@mac"))))).toMatchObject(refused);
    expect(await run(Effect.flip(old.board.updateTrace(() => [])))).toMatchObject(refused);
    expect((await run(fresh.board.snapshot())).palette).toBe("night");
    await run(fresh.board.setPalette("light", iid("tri@mac")));
    expect((await run(fresh.board.snapshot())).palette).toBe("light");
    await fresh.close();
  });

  it("reports a board directory it cannot remove", async () => {
    const dir = tempBoard();
    writeFileSync(join(dir, "boards"), "not a directory");
    const store = makeWorkspaceStore({ sql, boardDir: dir, fetchImpl: failing, allowedWebhookHosts: NO_HOSTS });
    expect(await run(Effect.flip(store.dropBoard(bid("x"))))).toMatchObject({ message: "cannot remove board x" });
  });

  it("probes multiple boards' seq and head in one call and drops removed boards", async () => {
    const dir = tempBoard();
    const store = makeWorkspaceStore({ sql, boardDir: dir, fetchImpl: failing, allowedWebhookHosts: NO_HOSTS });
    expect(await run(store.boardVersions!([]))).toEqual(new Map());
    const scope = await run(Scope.make());
    const a = await run(Scope.provide(scope)(store.openBoard(bid("alpha"))));
    const b = await run(Scope.provide(scope)(store.openBoard(bid("beta"))));
    const v1 = await run(store.boardVersions!([bid("alpha"), bid("beta")]));
    expect(v1.get(bid("alpha"))).toEqual({ seq: 0, head: null });
    expect(v1.get(bid("beta"))).toEqual({ seq: 0, head: null });
    await run(a.store.setPalette("light", iid("tri@mac")));
    const v2 = await run(store.boardVersions!([bid("alpha"), bid("beta")]));
    expect(v2.get(bid("alpha"))?.seq).toBe(1);
    expect(v2.get(bid("alpha"))?.head).not.toBeNull();
    expect(v2.get(bid("beta"))).toEqual({ seq: 0, head: null });
    await run(Scope.close(scope, Exit.void));
    await run(store.dropBoard(bid("beta")));
    const v3 = await run(store.boardVersions!([bid("alpha"), bid("beta")]));
    expect(v3.has(bid("alpha"))).toBe(true);
    expect(v3.has(bid("beta"))).toBe(false);
    void b;
  });
});
