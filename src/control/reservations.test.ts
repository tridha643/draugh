import { Effect, Layer, Result, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  agentCaller,
  cid,
  humanCaller,
  iid,
  makeCard,
  makeFakeAuthStore,
  makeFakeBoardStore,
  makeFakeEventBus,
} from "../../test/fakes.ts";
import type { Caller } from "../domain/api.ts";
import { ShapeId } from "../domain/canvas-shapes.ts";
import { ReserveRequest } from "../domain/reservations.ts";
import { readReservations, updateReservation } from "./reservations.ts";

const card = { kind: "card", id: cid("a") } as const;
const frameId = Schema.decodeSync(ShapeId)("fr-1");
const frame = { kind: "frame", id: frameId } as const;
const other: Caller = { ...agentCaller, instance: iid("claude@mac") };
const scoped = (...scopes: ReadonlyArray<"read" | "write" | "edit">): Caller => ({
  ...agentCaller,
  scopes: new Set(scopes),
});

const harness = () => {
  const store = makeFakeBoardStore({
    cards: [makeCard("a", { seq: 3 })],
    canvasFrames: [{ id: frameId, name: "Flow", x: 0, y: 0, w: 10, h: 10 }],
  });
  const bus = makeFakeEventBus();
  const auth = makeFakeAuthStore();
  const layer = Layer.mergeAll(store.layer, bus.layer, auth.layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) => run(Effect.flip(effect));
  return { bus, run, fail, store: store.shape, auth: auth.shape };
};

const minutesHeld = (hold: { readonly since: string; readonly expiresAt: string } | null) =>
  hold && (Date.parse(hold.expiresAt) - Date.parse(hold.since)) / 60_000;

describe("control/reservations", () => {
  it("names the holder to the next agent, then passes the card over on release", async () => {
    const { run, bus } = harness();
    const first = await run(updateReservation({ action: "claim", target: card, note: "copy" }, agentCaller));
    expect(first).toMatchObject({ held: true, reservation: { target: card, instance: "codex@vps-1", note: "copy" } });
    expect(minutesHeld(first.reservation)).toBe(10);
    expect(await run(updateReservation({ action: "claim", target: card }, other))).toMatchObject({
      held: false,
      reservation: { instance: "codex@vps-1", wantedBy: "claude@mac" },
    });
    expect(await run(updateReservation({ action: "release", target: card }, agentCaller))).toMatchObject({
      held: false,
      reservation: { instance: "claude@mac", note: null, wantedBy: null },
    });
    expect(await run(readReservations(scoped("read")))).toMatchObject({ reservations: [{ instance: "claude@mac" }] });
    expect(bus.log).toHaveLength(3);
    expect(bus.log[0]).toEqual({
      seq: 0,
      type: "reservation.updated",
      instance: "codex@vps-1",
      authorKind: "agent",
      at: expect.stringMatching(/^\d{4}-/),
      cardId: "a",
      markId: null,
    });
  });

  it("reserves a frame apart from the cards, for as long as asked", async () => {
    const { run, bus } = harness();
    const { reservation } = await run(updateReservation({ action: "claim", target: frame, minutes: 60 }, agentCaller));
    expect(minutesHeld(reservation)).toBe(60);
    expect(bus.log[0]?.cardId).toBeNull();
    expect(await run(updateReservation({ action: "claim", target: card }, other))).toMatchObject({ held: true });
  });

  it("lets a person release any reservation, after which the agent can't renew it", async () => {
    const { run, fail } = harness();
    await run(updateReservation({ action: "claim", target: card }, agentCaller));
    const { reservation: holder } = await run(updateReservation({ action: "claim", target: card }, other));
    if (!holder) throw new Error("expected a reservation");
    const release = { action: "release", target: card } as const;
    const refused = { _tag: "ConflictError", message: expect.stringContaining("It may have a new holder.") };
    expect(await fail(updateReservation(release, humanCaller))).toMatchObject(refused);
    expect(
      await fail(updateReservation({ ...release, holder: { ...holder, instance: other.instance } }, humanCaller)),
    ).toMatchObject(refused);
    expect(await run(updateReservation({ ...release, holder }, humanCaller))).toEqual({
      held: false,
      reservation: null,
    });
    expect(await fail(updateReservation({ action: "renew", target: card }, agentCaller))).toMatchObject({
      _tag: "ConflictError",
      message: "codex@vps-1 does not hold card a",
      currentBaseVersion: null,
    });
    for (const action of ["claim", "renew"] as const) {
      expect(await fail(updateReservation({ action, target: card }, humanCaller))).toMatchObject({
        _tag: "ForbiddenError",
        message:
          "Only agents reserve, and tri@mac is a person. An agent needs its own token from Account → Agent tokens.",
      });
    }
  });

  it("refuses another agent's release, missing scopes and things that aren't on the board", async () => {
    const { run, fail, bus } = harness();
    await run(updateReservation({ action: "claim", target: card }, agentCaller));
    expect(await fail(updateReservation({ action: "release", target: card }, other))).toMatchObject({
      _tag: "ForbiddenError",
      message: "Only its holder or a person may release card a",
    });
    expect(
      (await fail(updateReservation({ action: "claim", target: card }, scoped("read", "write")))).message,
    ).toContain('"edit"');
    expect((await fail(readReservations(scoped("edit")))).message).toContain('"read"');
    const missing = { kind: "card", id: cid("fr-1") } as const;
    for (const action of ["claim", "renew"] as const) {
      expect(await fail(updateReservation({ action, target: missing }, agentCaller))).toMatchObject({
        _tag: "NotFoundError",
        message: "card fr-1 not found",
      });
    }
    expect(bus.log).toHaveLength(1);
  });

  it("forgets the reservation of a deleted card", async () => {
    const { run, store } = harness();
    await run(updateReservation({ action: "claim", target: card }, agentCaller));
    await run(updateReservation({ action: "claim", target: frame }, agentCaller));
    await run(store.deleteCard(card.id, humanCaller.instance));
    expect((await run(readReservations(agentCaller))).reservations.map(({ target }) => target)).toEqual([frame]);
    expect(await run(updateReservation({ action: "release", target: card }, agentCaller))).toMatchObject({
      reservation: null,
    });
  });

  it("refuses an agent whose token was revoked or replaced after its request began", async () => {
    const { run, fail, auth } = harness();
    const { token } = await run(auth.issue({ instance: iid("grok@vm"), edit: true }, humanCaller.instance));
    const caller = await run(auth.verifyBearer(token));
    if (!caller) throw new Error("expected a caller");
    expect(await run(updateReservation({ action: "claim", target: card }, caller))).toMatchObject({ held: true });
    await run(auth.revoke(caller.instance));
    for (const action of ["claim", "renew", "release"] as const) {
      expect(await fail(updateReservation({ action, target: card }, caller))).toMatchObject({
        _tag: "ForbiddenError",
        message: "grok@vm no longer has access",
      });
    }
  });

  it("accepts whole minutes up to an hour and a short note", () => {
    const accepts = (more: object) =>
      Result.isSuccess(Schema.decodeUnknownResult(ReserveRequest)({ action: "claim", target: card, ...more }));
    expect([{}, { minutes: 1 }, { minutes: 60 }, { note: "x".repeat(120) }].map(accepts)).not.toContain(false);
    const refused = [{ minutes: 0 }, { minutes: 61 }, { minutes: 1.5 }, { note: "x".repeat(121) }, { action: "steal" }];
    expect([...refused, { target: { kind: "edge", id: "a" } }].map(accepts)).not.toContain(true);
  });
});
