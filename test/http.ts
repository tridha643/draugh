import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect, Layer } from "effect";
import { createDeskHttpServer } from "../src/adapters/http/server.ts";
import { makeAuthHandlers } from "../src/control/handlers.ts";
import type { CardRecord, MarkRecord } from "../src/domain/board.ts";
import {
  iid,
  makeFakeAuthStore,
  makeFakeCapture,
  makeFakeEventBus,
  makeFakeBoardStore,
  makeFakeHydrator,
  makeFakeWorkspaceStore,
  runWorkspace,
} from "./fakes.ts";

interface DraughOptions {
  readonly cards?: ReadonlyArray<CardRecord>;
  readonly marks?: ReadonlyArray<MarkRecord>;
}

/** A real Draugh HTTP server over in-memory ports on an ephemeral loopback port; loopback callers are `tri@mac`. */
export const startDraugh = async (opts: DraughOptions = {}) => {
  const bus = makeFakeEventBus();
  const workspaceStore = makeFakeWorkspaceStore();
  const layer = Layer.mergeAll(
    makeFakeBoardStore({ cards: opts.cards ?? [], marks: opts.marks ?? [] }).layer,
    makeFakeCapture().layer,
    bus.layer,
    makeFakeHydrator([]).layer,
    makeFakeAuthStore(new Map([["127.0.0.1", iid("tri@mac")]])).layer,
    workspaceStore.layer,
  );
  const { workspace } = runWorkspace(layer);
  const desk = createDeskHttpServer({
    workspace,
    auth: Effect.runSync(Effect.provide(makeAuthHandlers, layer)),
    tailnetOnly: true,
    sandboxOrigin: "http://127.0.0.1:4243",
    heartbeatMs: 1_000,
  });
  const server: Server = desk.server;
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = (): Promise<void> =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    });
  return { base, bus, workspace, workspaceStore, server, close };
};
