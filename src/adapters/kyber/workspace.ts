import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Result, Schema } from "effect";
import { DEFAULT_BOARD_ID, WorkspaceRegistry, seedRegistry, type BoardId } from "../../domain/workspace.ts";
import { InternalError } from "../../ports/errors.ts";
import { WorkspaceStore, type BoardVersion, type WorkspaceStoreShape } from "../../ports/workspace.ts";
import { makeEventBus, type HostLookup } from "../events/bus.ts";
import type { Sql } from "postgres";
import { boardKey } from "./database.ts";
import { eventLog } from "./events.ts";
import { readContainedText } from "./import.ts";
import { makeBoardStore } from "./store.ts";

const decodeRegistry = Schema.decodeUnknownSync(Schema.fromJsonString(WorkspaceRegistry));

interface WorkspaceStoreOptions {
  readonly sql: Sql;
  /** Dedicated pool for blocking Kyber watches; falls back to `sql` when omitted. */
  readonly watchSql?: Sql | undefined;
  /** The main board's directory (`.board/`); other boards live under `<boardDir>/boards/<id>/`. */
  readonly boardDir: string;
  readonly fetchImpl: typeof fetch;
  /** `DESK_WEBHOOK_ALLOWED_HOSTS`, shared by every board's event bus. */
  readonly allowedWebhookHosts: ReadonlySet<string>;
  /** Draugh's own listening ports, refused as loopback webhook targets. */
  readonly blockedWebhookPorts?: ReadonlySet<number>;
  /** Injected in tests so DNS lookups for board webhooks stay offline. */
  readonly lookupIp?: HostLookup;
}

const PG_TEXT_ARRAY = 1009;

export const makeWorkspaceStore = (opts: WorkspaceStoreOptions): WorkspaceStoreShape => {
  const { sql } = opts;
  const key = boardKey(opts.boardDir);
  const path = join(opts.boardDir, "workspace.json");
  const dirOf = (id: BoardId): string => join(opts.boardDir, "boards", id);
  const boardKeys = new Map<BoardId, string>([[DEFAULT_BOARD_ID, key]]);
  const keyOf = (id: BoardId): string => {
    const cached = boardKeys.get(id);
    if (cached !== undefined) return cached;
    const computed = boardKey(dirOf(id));
    boardKeys.set(id, computed);
    return computed;
  };
  return {
    read: () =>
      Effect.tryPromise({
        try: async () => {
          const [row] = await sql<
            { registry: string }[]
          >`select registry from draugh_workspaces where workspace=${key}`;
          if (row) return decodeRegistry(row.registry);
          const registry = existsSync(path)
            ? decodeRegistry(await readContainedText(opts.boardDir, path))
            : seedRegistry(new Date().toISOString());
          const [saved] = await sql<
            { registry: string }[]
          >`insert into draugh_workspaces(workspace,registry) values(${key},${JSON.stringify(registry)})
           on conflict(workspace) do update set workspace=excluded.workspace returning registry`;
          return decodeRegistry(saved?.registry);
        },
        catch: (cause) => new InternalError({ message: "cannot read workspace registry", cause }),
      }),
    update: (change) =>
      Effect.tryPromise({
        try: () =>
          sql.begin(async (tx) => {
            const [row] = await tx<
              { registry: string }[]
            >`select registry from draugh_workspaces where workspace=${key} for update`;
            const result = await Effect.runPromise(Effect.result(change(decodeRegistry(row?.registry))));
            if (Result.isSuccess(result))
              await tx`update draugh_workspaces set registry=${JSON.stringify(result.success[0])} where workspace=${key}`;
            return { result };
          }),
        catch: (cause) => new InternalError({ message: "cannot write workspace registry", cause }),
      }).pipe(Effect.flatMap(({ result }) => Effect.fromResult(result))),
    openBoard: (id, defaultPalette) =>
      Effect.gen(function* () {
        const closed = new AbortController();
        yield* Effect.addFinalizer(() => Effect.sync(() => closed.abort()));
        return {
          store: yield* makeBoardStore(sql, dirOf(id), defaultPalette, closed.signal),
          bus: yield* makeEventBus({
            eventLog: eventLog(sql, dirOf(id), opts.watchSql),
            boardDir: dirOf(id),
            fetchImpl: opts.fetchImpl,
            boardId: id,
            allowedWebhookHosts: opts.allowedWebhookHosts,
            blockedWebhookPorts: opts.blockedWebhookPorts,
            lookupIp: opts.lookupIp,
          }),
        };
      }),
    dropBoard: (id) =>
      Effect.tryPromise({
        try: async () => {
          boardKeys.delete(id);
          await rm(dirOf(id), { recursive: true, force: true });
          await sql`delete from draugh_boards where board=${boardKey(dirOf(id))}`;
        },
        catch: (cause) => new InternalError({ message: `cannot remove board ${id}`, cause }),
      }),
    boardVersions: (ids) =>
      Effect.tryPromise({
        try: async () => {
          if (ids.length === 0) return new Map<BoardId, BoardVersion>();
          const idByKey = new Map<string, BoardId>();
          const keys: Array<string> = [];
          for (const id of ids) {
            const k = keyOf(id);
            idByKey.set(k, id);
            keys.push(k);
          }
          const rows = await sql<
            { board: string; seq: string; head: string | null }[]
          >`select board,seq,head from draugh_boards where board = any(${sql.array(keys, PG_TEXT_ARRAY)})`;
          const out = new Map<BoardId, BoardVersion>();
          for (const row of rows) {
            const id = idByKey.get(row.board);
            if (id !== undefined) out.set(id, { seq: Number(row.seq), head: row.head });
          }
          return out;
        },
        catch: (cause) => new InternalError({ message: "cannot probe board versions", cause }),
      }),
  };
};

export const WorkspaceStoreLayer = (opts: WorkspaceStoreOptions): Layer.Layer<WorkspaceStore> =>
  Layer.succeed(WorkspaceStore, makeWorkspaceStore(opts));
