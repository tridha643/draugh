import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { InstanceId } from "../../domain/board.ts";
import type { EnrollmentTicket } from "../../ports/auth.ts";
import { instanceFromWhois, makeAuthStore, type AuthStoreOptions, type CommandRunner } from "./store.ts";

const iid = Schema.decodeSync(InstanceId);
const human = iid("tri@mac");
const request = { name: "codex", label: "vps-1", host: "vps-1", requestedScopes: ["read", "write"] } as const;
const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempAuthPath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "desk-auth-"));
  dirs.push(dir);
  return join(dir, "auth.json");
};

const clock = () => {
  const state = { ms: Date.parse("2026-01-15T10:00:00.000Z") };
  return { state, now: () => state.ms };
};

const enrollAndApprove = async (options: AuthStoreOptions = {}) => {
  const store = makeAuthStore(options);
  const ticket: EnrollmentTicket = await run(store.enroll(request));
  const grant = await run(store.approve(ticket.userCode.toLowerCase(), ["read", "write"], human));
  return { store, ticket, grant };
};

describe("adapters/auth/store", () => {
  it("checks full logins for direct peers and never trusts proxy identities from remote peers", async () => {
    const owner = "owner@example.org";
    const tailscaleLogins = new Set([owner]);
    const runCommand: CommandRunner = async () => JSON.stringify({ UserProfile: { LoginName: "owner@other.org" } });
    const store = makeAuthStore({ tailscaleLogins, tailscaleServe: true, runCommand });
    expect(await run(store.whois("100.64.0.1", owner))).toBeNull();
    const anonymous = makeAuthStore({ tailscaleLogins, runCommand: async () => "{}" });
    expect(await run(anonymous.whois("100.64.0.2"))).toBeNull();
    expect(await run(store.whois("127.0.0.1"))).toBeNull();
    expect(await run(store.whois("::1", null))).toBeNull();
    expect(await run(store.whois("::1", "owner@other.org"))).toBeNull();
    expect(await run(store.whois("::1", owner))).toMatchObject({ instance: "owner@tailnet" });
    const local = makeAuthStore({ runCommand });
    expect(await run(local.whois("100.64.0.1"))).toBeNull();
    expect(await run(local.whois("::1", owner))).toBeNull();
    expect(await run(local.whois("127.0.0.1", null))).toBeNull();
    expect(await run(local.whois("127.0.0.1"))).toMatchObject({ instance: "local@loopback" });
    expect(instanceFromWhois({ Node: { Tags: ["tag:server"] }, UserProfile: { LoginName: owner } })).toBeNull();
  });

  it("accepts only allowed exe.dev accounts from the loopback proxy", async () => {
    const exeDevEmails = new Set(["owner@example.org"]);
    const store = makeAuthStore({ exeDevEmails, tailscaleLogins: new Set(["tailnet@example.org"]) });
    expect(await run(store.whois("127.0.0.1", " Owner@Example.org "))).toMatchObject({
      kind: "human",
      instance: "owner@exe-dev",
    });
    for (const login of [undefined, null, "", "other@example.org", "tailnet@example.org"])
      expect(await run(store.whois("127.0.0.1", login))).toBeNull();
    expect(await run(store.whois("203.0.113.9", "owner@example.org"))).toBeNull();
    const disabled = makeAuthStore({ exeDevEmails: new Set() });
    expect(await run(disabled.whois("127.0.0.1"))).toMatchObject({ instance: "local@loopback" });
  });

  it("issues a human-readable device code with a ten minute expiry", async () => {
    const { now } = clock();
    const store = makeAuthStore({ now, approveBaseUrl: "http://desk.tail.ts.net:4242" });
    const ticket = await run(store.enroll(request));
    expect(ticket.userCode).toMatch(/^[A-HJ-NP-Z]{4}-\d{4}$/);
    expect(ticket.enrollmentId).toMatch(/^[0-9a-f]{32}$/);
    expect(ticket.approveUrl).toBe(`http://desk.tail.ts.net:4242/approve?code=${ticket.userCode}`);
    expect(ticket.expiresAt).toBe("2026-01-15T10:10:00.000Z");
    expect(await run(store.pollEnrollment(ticket.enrollmentId))).toEqual({ status: "pending" });
  });

  it("rejects a second active enrollment for the same instance until the first expires", async () => {
    const { state, now } = clock();
    const store = makeAuthStore({ now });
    const first = await run(store.enroll(request));
    const duplicate = await run(Effect.flip(store.enroll(request)));
    expect(duplicate).toMatchObject({ _tag: "ConflictError", currentBaseVersion: null });
    expect(await run(store.enroll({ ...request, label: "vps-2" }))).toBeDefined();

    state.ms += 10 * 60 * 1000;
    expect(await run(store.pollEnrollment(first.enrollmentId))).toEqual({ status: "expired" });
    const expiredApprove = await run(Effect.flip(store.approve(first.userCode, ["read"], human)));
    expect(expiredApprove._tag).toBe("NotFoundError");
    expect(await run(store.enroll(request))).toBeDefined();
  });

  it("delivers the bearer token exactly once, then reports claimed", async () => {
    const { store, ticket, grant } = await enrollAndApprove();
    expect(grant).toEqual({
      instance: "codex@vps-1",
      scopes: ["read", "write"],
      approvedBy: human,
      approvedAt: expect.any(String),
    });
    const approved = await run(store.pollEnrollment(ticket.enrollmentId));
    expect(approved).toMatchObject({ status: "approved", instance: "codex@vps-1", scopes: ["read", "write"] });
    expect(approved.status === "approved" && approved.token).toMatch(/^[0-9a-f]{64}$/);
    expect(await run(store.pollEnrollment(ticket.enrollmentId))).toEqual({ status: "claimed" });
    expect(await run(Effect.flip(store.approve(ticket.userCode, ["read"], human)))).toMatchObject({
      _tag: "NotFoundError",
    });
    expect(await run(Effect.flip(store.pollEnrollment("nope")))).toMatchObject({ _tag: "NotFoundError" });
  });

  it("verifies bearer tokens by hash and stops accepting them after revoke", async () => {
    const { store, ticket } = await enrollAndApprove();
    const status = await run(store.pollEnrollment(ticket.enrollmentId));
    const token = status.status === "approved" ? status.token : "";
    const caller = await run(store.verifyBearer(token));
    expect(caller).toEqual({ kind: "agent", instance: "codex@vps-1", scopes: new Set(["read", "write"]) });
    const tampered = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
    expect(await run(store.verifyBearer(tampered))).toBeNull();
    expect(await run(store.verifyBearer(""))).toBeNull();

    expect(await run(store.listGrants())).toHaveLength(1);
    expect(await run(store.revoke(iid("codex@vps-1")))).toBe(true);
    expect(await run(store.revoke(iid("codex@vps-1")))).toBe(false);
    expect(await run(store.verifyBearer(token))).toBeNull();
    expect(await run(store.listGrants())).toEqual([]);
  });

  it("persists hashed grants to auth.json and reloads them, never the raw token after claim", async () => {
    const persistPath = tempAuthPath();
    const { store, ticket } = await enrollAndApprove({ persistPath });
    const status = await run(store.pollEnrollment(ticket.enrollmentId));
    const token = status.status === "approved" ? status.token : "";
    const onDisk = readFileSync(persistPath, "utf8");
    expect(onDisk).not.toContain(token);
    expect(statSync(persistPath).mode & 0o777).toBe(0o600);

    const reloaded = makeAuthStore({ persistPath });
    expect(await run(reloaded.verifyBearer(token))).toMatchObject({ instance: "codex@vps-1" });
    expect(await run(reloaded.pollEnrollment(ticket.enrollmentId))).toEqual({ status: "claimed" });
  });

  it("maps loopback to the local human and tailnet peers through tailscale whois", async () => {
    const calls: Array<ReadonlyArray<string>> = [];
    const runCommand: CommandRunner = async (file, args) => {
      calls.push([file, ...args]);
      if (args.at(-1) === "100.64.0.9") throw new Error("no such peer");
      if (args.at(-1) === "100.64.0.8") return JSON.stringify({ UserProfile: { LoginName: "tagged-devices" } });
      return JSON.stringify({
        Node: { ComputedName: "MacBook-Pro.tail1234.ts.net" },
        UserProfile: { LoginName: "Tri.V@github" },
      });
    };
    const { state, now } = clock();
    const store = makeAuthStore({ runCommand, now, tailscaleLogins: new Set(["tri.v@github"]) });
    const local = await run(store.whois("::ffff:127.0.0.1"));
    expect(local).toEqual({
      kind: "human",
      instance: "local@loopback",
      scopes: new Set(["read", "write", "ingest", "webhooks"]),
    });
    expect(await run(store.whois("::1"))).toEqual(local);

    expect(await run(store.whois("100.101.102.103"))).toEqual({
      kind: "human",
      instance: "tri.v@macbook-pro",
      scopes: new Set(["read", "write", "ingest", "webhooks"]),
    });
    // Cached within TTL: repeat lookup avoids spawning tailscale whois again.
    expect(await run(store.whois("100.101.102.103"))).toMatchObject({ instance: "tri.v@macbook-pro" });
    expect(calls).toEqual([["tailscale", "whois", "--json", "100.101.102.103"]]);
    // At exact TTL expiry (expiresAt === now), refreshes via tailscale whois.
    state.ms += 30_000;
    expect(await run(store.whois("100.101.102.103"))).toMatchObject({ instance: "tri.v@macbook-pro" });
    expect(await run(store.whois("100.64.0.9"))).toBeNull();
    expect(await run(store.whois("100.64.0.8"))).toBeNull();
    expect(await run(store.whois("8.8.8.8"))).toBeNull();
    expect(calls).toHaveLength(4);
  });

  it("derives instance ids from whois payloads with hostname fallback", () => {
    expect(instanceFromWhois({ Node: { Hostinfo: { Hostname: "vps 1" } }, UserProfile: { LoginName: "a@b" } })).toBe(
      "a@vps-1",
    );
    expect(instanceFromWhois({ UserProfile: { LoginName: "a@b" } })).toBe("a@tailnet");
    expect(instanceFromWhois({})).toBeNull();
    expect(instanceFromWhois({ UserProfile: { LoginName: "tagged-devices" } })).toBeNull();
  });

  it("cleans up its unique temp file when persist fails and preserves the original write error", async () => {
    const blocked = tempAuthPath();
    const store = makeAuthStore({ persistPath: blocked });
    mkdirSync(join(blocked, "nested"), { recursive: true });
    await expect(
      run(store.enroll({ name: "codex", label: "vps", host: "vps", requestedScopes: ["read"] })),
    ).rejects.toThrow();
    expect(readdirSync(join(blocked, ".."))).toEqual(["auth.json"]);

    const missingParent = join(tempAuthPath(), "no-such-dir", "auth.json");
    const uncreated = makeAuthStore({ persistPath: missingParent });
    await expect(
      run(uncreated.enroll({ name: "codex", label: "vps", host: "vps", requestedScopes: ["read"] })),
    ).rejects.toThrow(/ENOENT.*no-such-dir/);
  });

  it("keeps a revoked agent out and lets the human retry when the revoke could not be saved", async () => {
    const persistPath = tempAuthPath();
    const { store, ticket } = await enrollAndApprove({ persistPath });
    const claimed = await run(store.pollEnrollment(ticket.enrollmentId));
    const token = "token" in claimed ? claimed.token : "";
    chmodSync(dirname(persistPath), 0o500);
    await expect(run(store.revoke(iid("codex@vps-1")))).rejects.toThrow("EACCES");
    expect(await run(store.verifyBearer(token))).toBeNull();
    expect(await run(store.listGrants())).toHaveLength(1);
    chmodSync(dirname(persistPath), 0o700);
    expect(await run(store.revoke(iid("codex@vps-1")))).toBe(true);
    expect(await run(store.listGrants())).toEqual([]);
    expect(await run(makeAuthStore({ persistPath }).verifyBearer(token))).toBeNull();
  });

  it("keeps the token for the next poll when claiming it could not be saved", async () => {
    const persistPath = tempAuthPath();
    const { store, ticket } = await enrollAndApprove({ persistPath });
    chmodSync(dirname(persistPath), 0o500);
    await expect(run(store.pollEnrollment(ticket.enrollmentId))).rejects.toThrow("EACCES");
    chmodSync(dirname(persistPath), 0o700);
    expect(await run(store.pollEnrollment(ticket.enrollmentId))).toMatchObject({ status: "approved" });
    expect(await run(store.pollEnrollment(ticket.enrollmentId))).toEqual({ status: "claimed" });
  });

  it("caps active pending enrollments and prunes expired ones to free capacity", async () => {
    const { state, now } = clock();
    const persistPath = tempAuthPath();
    const store = makeAuthStore({ now, persistPath, maxPendingEnrollments: 2 });
    const first = await run(store.enroll({ ...request, label: "a" }));
    const second = await run(store.enroll({ ...request, label: "b" }));
    const capped = await run(Effect.flip(store.enroll({ ...request, label: "c" })));
    expect(capped).toMatchObject({
      _tag: "UnavailableError",
      message: "pending enrollment cap (2) reached",
      retryAfterSeconds: 60,
    });

    // Approving one frees a pending slot immediately.
    await run(store.approve(first.userCode, ["read"], human));
    await run(store.enroll({ ...request, label: "c" }));
    expect((await run(Effect.flip(store.enroll({ ...request, label: "d" }))))._tag).toBe("UnavailableError");

    // Expiring all pending enrollments prunes them from memory and disk, freeing capacity again.
    state.ms += 10 * 60 * 1000;
    const fresh = await run(store.enroll({ ...request, label: "d" }));
    expect(fresh.enrollmentId).toBeDefined();
    expect((await run(Effect.flip(store.pollEnrollment(second.enrollmentId))))._tag).toBe("NotFoundError");
    const persisted = JSON.parse(readFileSync(persistPath, "utf8")) as { enrollments: Array<{ enrollmentId: string }> };
    expect(persisted.enrollments.map((e) => e.enrollmentId)).toEqual([fresh.enrollmentId]);

    // Approving an active enrollment also prunes expired enrollments from auth.json.
    state.ms += 5 * 60 * 1000;
    const active = await run(store.enroll({ ...request, label: "e" }));
    state.ms += 5 * 60 * 1000; // `fresh` is now expired, `active` still has 5 minutes left
    await run(store.approve(active.userCode, ["read"], human));
    const afterApprove = JSON.parse(readFileSync(persistPath, "utf8")) as {
      enrollments: Array<{ enrollmentId: string }>;
    };
    expect(afterApprove.enrollments.map((e) => e.enrollmentId)).toEqual([active.enrollmentId]);

    // Reloading with a lower cap than existing active pending enrollments still blocks new enrollments (> maxPending).
    await run(store.enroll({ ...request, label: "f" }));
    await run(store.enroll({ ...request, label: "g" }));
    const tighter = makeAuthStore({ now, persistPath, maxPendingEnrollments: 1 });
    expect((await run(Effect.flip(tighter.enroll({ ...request, label: "h" }))))._tag).toBe("UnavailableError");
  });

  it("coalesces concurrent tailscale whois subprocesses per IP and clears in-flight state on failure", async () => {
    let calls = 0;
    let releaseFirst!: (value: string) => void;
    let failNext = false;
    const runCommand: CommandRunner = async (_file, _args) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<string>((resolve) => {
          releaseFirst = resolve;
        });
      }
      if (failNext) throw new Error("transient failure");
      return JSON.stringify({
        Node: { ComputedName: "mac.tail.ts.net" },
        UserProfile: { LoginName: "tri@github" },
      });
    };
    const store = makeAuthStore({ runCommand, tailscaleLogins: new Set(["tri@github"]) });
    const pending = Promise.all(Array.from({ length: 5 }, () => run(store.whois("100.64.1.10"))));
    expect(calls).toBe(1);
    releaseFirst(
      JSON.stringify({
        Node: { ComputedName: "mac.tail.ts.net" },
        UserProfile: { LoginName: "tri@github" },
      }),
    );
    const resolved = await pending;
    expect(resolved).toHaveLength(5);
    for (const caller of resolved) expect(caller).toMatchObject({ kind: "human", instance: "tri@mac" });
    expect(calls).toBe(1);

    // Failed lookup clears in-flight tracking so a subsequent lookup retries and succeeds.
    failNext = true;
    expect(await run(store.whois("100.64.1.11"))).toBeNull();
    expect(calls).toBe(2);
    failNext = false;
    expect(await run(store.whois("100.64.1.11"))).toMatchObject({ kind: "human", instance: "tri@mac" });
    expect(calls).toBe(3);
  });
});
