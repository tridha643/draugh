import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";
import { agentCaller, humanCaller, iid, makeFakeAuthStore } from "../../test/fakes.ts";
import { approveAgent, enrollAgent, listAgentGrants, pollAgentEnrollment, revokeAgent } from "./auth.ts";

const harness = () => {
  const auth = makeFakeAuthStore();
  const layer = Layer.merge(auth.layer, TestClock.layer());
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(effect, layer));
  const fail = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(Effect.provide(Effect.flip(effect), layer));
  return { run, fail };
};

const request = { name: "codex", label: "vps-1", host: "vps-1", requestedScopes: ["read" as const] };

describe("control/auth", () => {
  it("enrolls, lets a human approve, and hands the token out once", async () => {
    const { run } = harness();
    const ticket = await run(enrollAgent(request));
    expect(await run(pollAgentEnrollment(ticket.enrollmentId))).toEqual({ status: "pending" });
    const grant = await run(approveAgent({ userCode: ticket.userCode, scopes: ["read", "write"] }, humanCaller));
    expect(grant).toMatchObject({ instance: "codex@vps-1", scopes: ["read", "write"], approvedBy: "tri@mac" });
    expect(await run(pollAgentEnrollment(ticket.enrollmentId))).toMatchObject({
      status: "approved",
      token: expect.any(String),
    });
    expect(await run(pollAgentEnrollment(ticket.enrollmentId))).toEqual({ status: "claimed" });
  });

  it("long-polls while pending and returns as soon as the human approves", async () => {
    const { run } = harness();
    const status = await run(
      Effect.gen(function* () {
        const ticket = yield* enrollAgent(request);
        const fiber = yield* Effect.forkChild(pollAgentEnrollment(ticket.enrollmentId, 60));
        yield* TestClock.adjust("2 seconds");
        yield* approveAgent({ userCode: ticket.userCode, scopes: ["read"] }, humanCaller);
        yield* TestClock.adjust("1 second");
        return yield* Fiber.join(fiber);
      }),
    );
    expect(status.status).toBe("approved");
  });

  it("gives up after waitSeconds and reports pending", async () => {
    const { run } = harness();
    const status = await run(
      Effect.gen(function* () {
        const ticket = yield* enrollAgent(request);
        const fiber = yield* Effect.forkChild(pollAgentEnrollment(ticket.enrollmentId, 2));
        yield* TestClock.adjust("2 seconds");
        return yield* Fiber.join(fiber);
      }),
    );
    expect(status).toEqual({ status: "pending" });
  });

  it("rounds a fractional wait up to whole polls", async () => {
    const { run } = harness();
    const status = await run(
      Effect.gen(function* () {
        const ticket = yield* enrollAgent(request);
        const fiber = yield* Effect.forkChild(pollAgentEnrollment(ticket.enrollmentId, 1.5));
        yield* TestClock.adjust("2 seconds");
        return yield* Fiber.join(fiber);
      }),
    );
    expect(status).toEqual({ status: "pending" });
  });

  it("404s on an unknown enrollment", async () => {
    const { fail } = harness();
    expect((await fail(pollAgentEnrollment("enr-404")))._tag).toBe("NotFoundError");
  });

  it("restricts approve, revoke, and listGrants to humans", async () => {
    const { run, fail } = harness();
    const ticket = await run(enrollAgent(request));
    const approve = await fail(approveAgent({ userCode: ticket.userCode, scopes: ["read"] }, agentCaller));
    expect(approve).toMatchObject({ _tag: "ForbiddenError", message: "Only humans may approve agents." });
    expect(await fail(revokeAgent({ instance: iid("codex@vps-1") }, agentCaller))).toMatchObject({
      message: "Only humans may revoke agents.",
    });
    expect(await fail(listAgentGrants(agentCaller))).toMatchObject({ message: "Only humans may list agent grants." });
  });

  it("lists and revokes grants for humans", async () => {
    const { run } = harness();
    const ticket = await run(enrollAgent(request));
    await run(approveAgent({ userCode: ticket.userCode, scopes: ["read"] }, humanCaller));
    await run(pollAgentEnrollment(ticket.enrollmentId));
    expect((await run(listAgentGrants(humanCaller))).map((g) => g.instance)).toEqual(["codex@vps-1"]);
    expect(await run(revokeAgent({ instance: iid("codex@vps-1") }, humanCaller))).toEqual({ revoked: true });
    expect(await run(revokeAgent({ instance: iid("codex@vps-1") }, humanCaller))).toEqual({ revoked: false });
    expect(await run(listAgentGrants(humanCaller))).toEqual([]);
  });
});
