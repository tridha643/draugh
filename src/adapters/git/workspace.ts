import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Schema } from "effect";
import { WorkspaceRegistry, seedRegistry, type BoardId } from "../../domain/workspace.ts";
import { InternalError } from "../../ports/errors.ts";
import { WorkspaceStore, type WorkspaceStoreShape } from "../../ports/workspace.ts";
import { makeEventBus, type HostLookup } from "../events/bus.ts";
import { writeAtomicFile } from "../fs/atomic.ts";
import { makeGitBoardStore } from "./store.ts";

const decodeRegistry = Schema.decodeUnknownSync(Schema.fromJsonString(WorkspaceRegistry));

interface WorkspaceStoreOptions {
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

const writeRegistry = async (path: string, registry: WorkspaceRegistry): Promise<void> =>
  writeAtomicFile(path, `${JSON.stringify(registry, null, 2)}\n`);

const readOrSeed = async (boardDir: string, path: string): Promise<WorkspaceRegistry> => {
  if (existsSync(path)) return decodeRegistry(await readFile(path, "utf8"));
  const seeded = seedRegistry(new Date().toISOString());
  await mkdir(boardDir, { recursive: true });
  await writeRegistry(path, seeded);
  return seeded;
};

export const makeWorkspaceStore = (opts: WorkspaceStoreOptions): WorkspaceStoreShape => {
  const path = join(opts.boardDir, "workspace.json");
  const dirOf = (id: BoardId): string => join(opts.boardDir, "boards", id);
  return {
    read: () =>
      Effect.tryPromise({
        try: () => readOrSeed(opts.boardDir, path),
        catch: (cause) => new InternalError({ message: "cannot read workspace.json", cause }),
      }),
    write: (registry) =>
      Effect.tryPromise({
        try: () => writeRegistry(path, registry),
        catch: (cause) => new InternalError({ message: "cannot write workspace.json", cause }),
      }),
    openBoard: (id, defaultPalette) =>
      Effect.all({
        store: makeGitBoardStore(dirOf(id), defaultPalette),
        bus: makeEventBus({
          boardDir: dirOf(id),
          fetchImpl: opts.fetchImpl,
          boardId: id,
          allowedWebhookHosts: opts.allowedWebhookHosts,
          blockedWebhookPorts: opts.blockedWebhookPorts,
          lookupIp: opts.lookupIp,
        }),
      }),
    dropBoard: (id) =>
      Effect.tryPromise({
        try: () => rm(dirOf(id), { recursive: true, force: true }),
        catch: (cause) => new InternalError({ message: `cannot remove board ${id}`, cause }),
      }),
  };
};

export const WorkspaceStoreLayer = (opts: WorkspaceStoreOptions): Layer.Layer<WorkspaceStore> =>
  Layer.succeed(WorkspaceStore, makeWorkspaceStore(opts));
