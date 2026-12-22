import { join } from "node:path";
import { Effect, Layer, ManagedRuntime } from "effect";
import { AuthStoreLayer } from "../adapters/auth/store.ts";
import { AssetStoreLayer } from "../adapters/fs/assets.ts";
import { CaptureServiceLayer } from "../adapters/chromium/capture.ts";
import { EventBusLayer } from "../adapters/events/bus.ts";
import { XHydratorLayer } from "../adapters/fxtwitter/client.ts";
import { connectDatabase, connectWatchDatabase } from "../adapters/kyber/database.ts";
import { eventLog } from "../adapters/kyber/events.ts";
import { BoardStoreLayer } from "../adapters/kyber/store.ts";
import { WorkspaceStoreLayer } from "../adapters/kyber/workspace.ts";
import { makeWorkspaceHandlers } from "../control/workspace.ts";
import type { DeskEnv } from "../domain/env.ts";
import { type RuntimeCtx, DeskWorkspace, originOf, type LocalCtx } from "./cli-context.ts";

type Sql = Awaited<ReturnType<typeof connectDatabase>>;

const buildDeskLayer = (sql: Sql, watchSql: Sql, env: DeskEnv, fetchImpl: typeof fetch, held: RuntimeCtx["held"]) =>
  Layer.effect(DeskWorkspace, makeWorkspaceHandlers({ getHeldConnections: () => held.count() })).pipe(
    Layer.provideMerge(buildPortsLayer(sql, watchSql, env, fetchImpl)),
  );

const buildPortsLayer = (sql: Sql, watchSql: Sql, env: DeskEnv, fetchImpl: typeof fetch) => {
  const blockedWebhookPorts = new Set([env.port, env.sandboxPort]);
  const assetsDir = join(env.boardDir, "assets");
  return Layer.mergeAll(
    BoardStoreLayer(sql, env.boardDir),
    AuthStoreLayer({
      tailscaleLogins: env.tailscaleLogins,
      tailscaleServe: env.tailscaleServe,
      exeDevEmails: env.exeDevEmails,
      persistPath: join(env.boardDir, "auth.json"),
      approveBaseUrl: (env.approvalOrigin ?? originOf(env.host, env.port)) + env.basePath,
    }),
    XHydratorLayer({ fetchImpl }),
    EventBusLayer({
      eventLog: eventLog(sql, env.boardDir, watchSql),
      boardDir: env.boardDir,
      fetchImpl,
      allowedWebhookHosts: env.webhookAllowedHosts,
      blockedWebhookPorts,
    }),
    CaptureServiceLayer({
      allowedOrigins: new Set([originOf(env.host, env.port), originOf(env.host, env.sandboxPort)]),
      xProfileDir: env.xProfileDir,
      assetsDir,
    }),
    WorkspaceStoreLayer({
      sql,
      watchSql,
      boardDir: env.boardDir,
      fetchImpl,
      allowedWebhookHosts: env.webhookAllowedHosts,
      blockedWebhookPorts,
    }),
    AssetStoreLayer(assetsDir),
  );
};

export const withRuntime =
  (command: (ctx: RuntimeCtx) => Promise<number>) =>
  async (ctx: LocalCtx): Promise<number> => {
    const held = { count: () => 0 };
    const url = ctx.io.env["DESK_DATABASE_URL"];
    const sql = await connectDatabase(url);
    const watchSql = connectWatchDatabase(url);
    const runtime = ManagedRuntime.make(buildDeskLayer(sql, watchSql, ctx.env, ctx.io.fetchImpl, held));
    try {
      const workspace = await runtime.runPromise(Effect.service(DeskWorkspace));
      return await command({ ...ctx, runtime, workspace, handlers: workspace.main, held });
    } finally {
      await runtime.dispose().finally(() => sql.end().finally(() => watchSql.end()));
    }
  };
