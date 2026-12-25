import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { InstanceId } from "../../domain/board-ids.ts";
import type { EnrollmentTicket } from "../../ports/auth.ts";
import { createTicket, oauthDelivery } from "./enrollment.ts";
import { defaultRunner, instanceFromWhois, type CommandRunner } from "./whois.ts";
import { makeAuthStore, type AuthStoreOptions } from "./store.ts";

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
  it("always pads user codes to four digits", () => {
    for (let n = 0; n < 500; n++) expect(createTicket("http://b", 0).userCode).toMatch(/^[A-HJ-NP-Z]{4}-\d{4}$/);
  });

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

  it("rejects tagged devices even when the reported login maps directly to a human", async () => {
    const owner = "owner@example.org";
    const store = makeAuthStore({
      tailscaleLogins: new Map([[owner, human]]),
      runCommand: async () => JSON.stringify({ Node: { Tags: ["tag:server"] }, UserProfile: { LoginName: owner } }),
    });
    expect(await run(store.whois("100.64.0.1"))).toBeNull();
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
    expect(ticket.approveUrl).toBe(`http://desk.tail.ts.net:4242/login?code=${ticket.userCode}`);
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

  it("lists and restores what each grant allows", async () => {
    const persistPath = tempAuthPath();
    const store = makeAuthStore({ persistPath });
    const plain = await run(store.issue({ instance: iid("codex@mac") }, human));
    const http = await run(store.issue({ instance: iid("http@only"), apiOnly: true }, human));
    const remote = await run(store.issue({ instance: iid("grok@bot"), remoteMcp: true }, human));
    for (const current of [store, makeAuthStore({ persistPath })]) {
      const flags = (await run(current.listGrants())).map(({ instance, apiOnly, remoteMcp }) => [
        instance,
        apiOnly,
        remoteMcp,
      ]);
      expect(flags).toEqual([
        ["codex@mac", undefined, undefined],
        ["http@only", true, undefined],
        ["grok@bot", undefined, true],
      ]);
      const who = async (token: string) => {
        const caller = await run(current.verifyBearer(token));
        return [caller?.apiOnly, caller?.remoteMcp];
      };
      expect(await who(plain.token)).toEqual([undefined, undefined]);
      expect(await who(http.token)).toEqual([true, undefined]);
      expect(await who(remote.token)).toEqual([undefined, true]);
    }
  });

  it("drops the retired scope from stored grants and requests without discarding active permissions", async () => {
    const persistPath = tempAuthPath();
    const store = makeAuthStore({ persistPath });
    const { token } = await run(store.issue({ instance: iid("codex@mac") }, human));
    await run(store.enroll(request));
    const saved = readFileSync(persistPath, "utf8");
    writeFileSync(persistPath, saved.replaceAll('"read"', '"read", "ingest"'));
    const restored = makeAuthStore({ persistPath });
    expect((await run(restored.verifyBearer(token)))?.scopes).toEqual(new Set(["read"]));
    expect((await run(restored.pending()))[0]?.requestedScopes).toEqual(request.requestedScopes);
    writeFileSync(persistPath, saved.replaceAll('"read"', '"read", "unknown"'));
    expect(() => makeAuthStore({ persistPath })).toThrow();
  });

  it("explains refused reviews and acts only on the code given", async () => {
    const { state, now } = clock();
    const store = makeAuthStore({ now });
    const first = await run(store.enroll(request));
    const second = await run(store.enroll({ ...request, name: "pi" }));
    expect(await run(store.deny(` ${second.userCode.toLowerCase()} `))).toBe(true);
    expect((await run(store.pending())).map((p) => p.instance)).toEqual(["codex@vps-1"]);
    expect(await run(store.deny("none"))).toBe(false);
    const refused = (code: string, scopes: ReadonlyArray<"read" | "edit">) =>
      run(Effect.flip(store.approve(code, scopes, human)));
    expect(await refused(" none ", ["read"])).toMatchObject({ message: "no pending enrollment for code NONE" });
    expect(await refused(first.userCode, ["read", "edit"])).toMatchObject({
      message: "Reserved identity or invalid requested scopes",
    });
    expect(await run(Effect.flip(store.pollEnrollment("none")))).toMatchObject({
      message: "Unknown or expired enrollment",
    });
    state.ms += 10 * 60 * 1000;
    await run(store.approveOAuth("oauth:key", { instance: iid("grok@bot") }, human));
    expect(await run(Effect.flip(store.pollEnrollment(first.enrollmentId)))).toMatchObject({ _tag: "NotFoundError" });
  });

  it("reads approvals and requests saved without optional fields", async () => {
    const { now } = clock();
    const persistPath = tempAuthPath();
    const saved = { instance: "codex@mac", expiresAt: "2026-01-15T10:05:00.000Z" };
    const enrollments = [
      { ...saved, enrollmentId: "a", userCode: "A", status: "approved" },
      { ...saved, enrollmentId: "p", userCode: "P", status: "pending" },
    ];
    writeFileSync(persistPath, JSON.stringify({ enrollments, grants: [] }));
    const store = makeAuthStore({ now, persistPath });
    expect(await run(store.pending())).toEqual([{ ...saved, userCode: "P", host: "unknown", requestedScopes: [] }]);
    expect(await run(store.pollEnrollment("a"))).toEqual({ status: "denied" });
    expect(await run(store.listGrants())).toEqual([]);
  });

  it("preserves the previous delivery until another MCP request is approved", async () => {
    const store = makeAuthStore();
    const start = () => run(store.enroll(request));
    const first = await start();
    await run(store.approve(first.userCode, ["read"], human));
    const second = await start();
    await run(store.approve(second.userCode, ["read"], human));
    expect(await run(store.pollEnrollment(first.enrollmentId))).toEqual({ status: "denied" });
    expect(await run(store.pollEnrollment(second.enrollmentId))).toMatchObject({ status: "approved" });
  });

  it("delivers the bearer token exactly once, then reports claimed", async () => {
    const { store, ticket, grant } = await enrollAndApprove();
    expect(grant).toEqual({
      instance: "codex@vps-1",
      scopes: ["read", "write"],
      approvedBy: human,
    });
    const approved = await run(store.pollEnrollment(ticket.enrollmentId));
    expect(approved).toMatchObject({ status: "approved", instance: "codex@vps-1", scopes: ["read", "write"] });
    expect(approved.status === "approved" && approved.token).toMatch(/^drg_[0-9a-f]{64}$/);
    expect(await run(store.pollEnrollment(ticket.enrollmentId))).toEqual({ status: "claimed" });
    expect(await run(Effect.flip(store.approve(ticket.userCode, ["read"], human)))).toMatchObject({
      _tag: "NotFoundError",
    });
    expect(await run(Effect.flip(store.pollEnrollment("nope")))).toMatchObject({ _tag: "NotFoundError" });
  });

  it("keeps claim secrets out of human review and enforces denial, scope and expiry", async () => {
    const { state, now } = clock();
    const persistPath = tempAuthPath();
    const store = makeAuthStore({ now, persistPath });
    const first = await run(store.enroll(request));
    const resumed = makeAuthStore({ now, persistPath });
    expect(await run(resumed.pending())).toEqual([
      {
        userCode: first.userCode,
        instance: "codex@vps-1",
        host: request.host,
        requestedScopes: request.requestedScopes,
        expiresAt: first.expiresAt,
      },
    ]);
    expect(await run(Effect.flip(resumed.approve(first.userCode, ["webhooks"], human)))).toMatchObject({
      _tag: "BadRequestError",
    });
    expect(await run(resumed.deny(first.userCode))).toBe(true);
    expect(await run(resumed.deny(first.userCode))).toBe(false);
    expect(await run(resumed.pollEnrollment(first.enrollmentId))).toEqual({ status: "denied" });
    expect(await run(resumed.pending())).toEqual([]);
    const second = await run(resumed.enroll(request));
    await run(resumed.approve(second.userCode, ["read"], human));
    state.ms += 600000;
    expect(await run(resumed.pollEnrollment(second.enrollmentId))).toEqual({ status: "expired" });
    expect(await run(resumed.listGrants())).toEqual([]);
    expect(await run(resumed.enroll(request))).toBeDefined();
  });

  it("replaces an OAuth connection only once collected, after a review of the current grant", async () => {
    const { state, now } = clock();
    const persistPath = tempAuthPath();
    const store = makeAuthStore({ now, persistPath, maxPendingEnrollments: 0 });
    const instance = iid("grok@review");
    const approve = (key: string, replace?: string) =>
      run(store.approveOAuth(oauthDelivery(key), { instance, edit: true, ...(replace && { replace }) }, human));
    const collect = async (key: string, from = store) => {
      const reply = await run(from.pollEnrollment(oauthDelivery(key)));
      return reply.status === "approved" ? reply.token : reply.status;
    };
    const current = async () => (await run(store.listGrants()))[0]!;
    await approve("a");
    expect(await run(store.pending())).toEqual([]);
    expect(await run(store.listGrants())).toEqual([]);
    const first = await collect("a", store);
    expect(first).toMatch(/^mcp_drg_/);
    expect(await current()).toMatchObject({ remoteMcp: true, scopes: ["read", "edit"], approvedBy: human });
    await expect(approve("b")).rejects.toThrow(/Refresh before replacing/);
    await expect(approve("b", "stale")).rejects.toThrow(/Refresh before replacing/);

    await approve("lost", (await current()).approvedAt);
    state.ms += 600000;
    expect(await collect("lost")).toBe("expired");
    expect(await run(store.verifyBearer(first, true))).toMatchObject({ instance });

    await approve("b", (await current()).approvedAt);
    expect(await run(store.verifyBearer(first, true))).toMatchObject({ instance });
    const second = await collect("b", makeAuthStore({ now, persistPath }));
    const resumed = makeAuthStore({ now, persistPath });
    expect(await run(resumed.verifyBearer(first, true))).toBeNull();
    expect(await run(resumed.verifyBearer(second, true))).toMatchObject({ instance });
    expect(await run(resumed.verifyBearer(second))).toBeNull();
    expect(readFileSync(persistPath, "utf8")).not.toMatch(/drg_/);
  });

  it("keeps grants and drops requests saved in an older format", async () => {
    const persistPath = tempAuthPath();
    const { store, ticket } = await enrollAndApprove({ persistPath });
    const reply = await run(store.pollEnrollment(ticket.enrollmentId));
    const token = reply.status === "approved" ? reply.token : "";
    const saved = JSON.parse(readFileSync(persistPath, "utf8"));
    saved.enrollments = [{ ...saved.enrollments[0], status: "invited" }];
    writeFileSync(persistPath, JSON.stringify(saved));
    const upgraded = makeAuthStore({ persistPath });
    expect(await run(upgraded.verifyBearer(token))).toMatchObject({ instance: "codex@vps-1" });
    expect((await run(Effect.flip(upgraded.pollEnrollment(ticket.enrollmentId))))._tag).toBe("NotFoundError");
  });

  it("retires pending MCP approvals on direct issue and revoke, including across restarts", async () => {
    const persistPath = tempAuthPath();
    const store = makeAuthStore({ persistPath });
    const first = await run(store.enroll(request));
    const grant = await run(store.issue({ instance: iid("codex@vps-1"), apiOnly: true }, human));
    const resumed = makeAuthStore({ persistPath });
    expect(await run(resumed.verifyBearer(grant.token))).toMatchObject({ apiOnly: true });
    expect(await run(resumed.pollEnrollment(first.enrollmentId))).toEqual({ status: "denied" });
    expect((await run(Effect.flip(resumed.approve(first.userCode, ["read"], human))))._tag).toBe("NotFoundError");
    const second = await run(resumed.enroll(request));
    await run(resumed.revoke(grant.instance));
    expect(await run(resumed.pollEnrollment(second.enrollmentId))).toEqual({ status: "denied" });
  });

  it("persists only the hash of a named token and keeps stale approvals from replacing it", async () => {
    const persistPath = tempAuthPath();
    const store = makeAuthStore({ persistPath });
    const req = { instance: iid("codex@laptop"), write: false, remoteMcp: true };
    const first = await run(store.issue(req, human));
    expect(readFileSync(persistPath, "utf8")).not.toContain(first.token);
    const resumed = makeAuthStore({ persistPath });
    expect(await run(resumed.verifyBearer(first.token))).toMatchObject({
      instance: req.instance,
      remoteMcp: true,
      scopes: new Set(["read"]),
    });
    expect((await run(Effect.flip(resumed.issue(req, human))))._tag).toBe("ConflictError");
    expect((await run(Effect.flip(resumed.issue({ ...req, replace: "stale" }, human))))._tag).toBe("ConflictError");
    const updated = await run(resumed.issue({ ...req, remoteMcp: false, replace: first.approvedAt }, human));
    expect(await run(resumed.verifyBearer(first.token))).toBeNull();
    expect((await run(resumed.verifyBearer(updated.token)))?.remoteMcp).toBeUndefined();
  });

  it("verifies bearer tokens by hash and stops accepting them after revoke", async () => {
    const { store, ticket } = await enrollAndApprove();
    const status = await run(store.pollEnrollment(ticket.enrollmentId));
    const token = status.status === "approved" ? status.token : "";
    const caller = await run(store.verifyBearer(token));
    expect(caller).toEqual({
      kind: "agent",
      instance: "codex@vps-1",
      scopes: new Set(["read", "write"]),
      grantedAt: expect.stringMatching(/^\d{4}-/),
    });
    const tampered = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
    expect(await run(store.verifyBearer(tampered))).toBeNull();
    expect(await run(store.verifyBearer(""))).toBeNull();

    expect(await run(store.listGrants())).toHaveLength(1);
    expect(await run(store.revoke(iid("codex@vps-1")))).toBe(true);
    expect(await run(store.revoke(iid("codex@vps-1")))).toBe(false);
    expect(await run(store.verifyBearer(token))).toBeNull();
    expect(await run(store.listGrants())).toEqual([]);
  });

  it("tells a caller's replaced or revoked token from its current one", async () => {
    const store = makeAuthStore();
    const callerOf = async (token: string) => (await run(store.verifyBearer(token)))!;
    const first = await run(store.issue({ instance: iid("codex@laptop") }, human));
    const before = await callerOf(first.token);
    expect(store.isRevoked(before)).toBe(false);
    const second = await run(store.issue({ instance: iid("codex@laptop"), replace: first.approvedAt }, human));
    const after = await callerOf(second.token);
    expect([before, after].map(store.isRevoked)).toEqual([true, false]);
    expect(store.isRevoked({ kind: "human", instance: after.instance, scopes: new Set() })).toBe(false);
    await run(store.revoke(iid("codex@laptop")));
    expect(store.isRevoked(after)).toBe(true);
    expect(store.isRevoked({ kind: "agent", instance: iid("local@mcp"), scopes: new Set() })).toBe(false);
  });

  it("stops accepting a saved token that has the name of a built-in caller", async () => {
    const persistPath = tempAuthPath();
    const { token } = await run(makeAuthStore({ persistPath }).issue({ instance: iid("codex@laptop") }, human));
    writeFileSync(persistPath, readFileSync(persistPath, "utf8").replace("codex@laptop", "local@mcp"));
    const restored = makeAuthStore({ persistPath });
    expect(await run(restored.verifyBearer(token))).toBeNull();
    expect(await run(restored.listGrants())).toEqual([]);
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
      scopes: new Set(["read", "write", "edit", "webhooks"]),
    });
    expect(await run(store.whois("::1"))).toEqual(local);

    expect(await run(store.whois("100.101.102.103"))).toEqual({
      kind: "human",
      instance: "tri.v@macbook-pro",
      scopes: new Set(["read", "write", "edit", "webhooks"]),
    });
    expect(await run(store.whois("100.101.102.103"))).toMatchObject({ instance: "tri.v@macbook-pro" });
    expect(calls).toEqual([["tailscale", "whois", "--json", "100.101.102.103"]]);
    state.ms += 29_999;
    await run(store.whois("100.101.102.103"));
    expect(calls).toHaveLength(1);
    state.ms += 1;
    expect(await run(store.whois("100.101.102.103"))).toMatchObject({ instance: "tri.v@macbook-pro" });
    expect(await run(store.whois("100.64.0.9"))).toBeNull();
    expect(await run(store.whois("100.64.0.8"))).toBeNull();
    expect(await run(store.whois("8.8.8.8"))).toBeNull();
    expect(calls).toHaveLength(4);
  });

  it("runs a real command and returns what it prints", async () => {
    expect(await defaultRunner(process.execPath, ["-p", "6 * 7"])).toBe("42\n");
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

  it("retires an uncollected approval on revoke and a same-tick direct replacement", async () => {
    const { now } = clock();
    const persistPath = tempAuthPath();
    const { store, ticket } = await enrollAndApprove({ persistPath, now });
    await run(store.pollEnrollment(ticket.enrollmentId));
    const [grant] = await run(store.listGrants());
    if (!grant) throw new Error("expected a grant");
    const req = { instance: grant.instance, write: false, replace: grant.approvedAt };
    const next = await run(store.issue(req, human));
    expect(next.approvedAt).not.toBe(grant.approvedAt);
    expect((await run(Effect.flip(store.issue(req, human))))._tag).toBe("ConflictError");
    expect(await run(store.pollEnrollment(ticket.enrollmentId))).toEqual({ status: "claimed" });
    const pending = await run(store.enroll(request));
    await run(store.approve(pending.userCode, ["read"], human));
    await run(store.revoke(grant.instance));
    expect(await run(store.revoke(grant.instance))).toBe(false);
    const uncollected = await run(store.enroll(request));
    await run(store.approve(uncollected.userCode, ["read"], human));
    expect(await run(store.revoke(grant.instance))).toBe(true);
    expect(await run(store.pollEnrollment(uncollected.enrollmentId))).toEqual({ status: "denied" });
    expect(await run(makeAuthStore({ persistPath, now }).pollEnrollment(pending.enrollmentId))).toEqual({
      status: "denied",
    });
    expect(readFileSync(persistPath, "utf8")).not.toContain(next.token);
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

    await run(store.approve(first.userCode, ["read"], human));
    await run(store.enroll({ ...request, label: "c" }));
    expect((await run(Effect.flip(store.enroll({ ...request, label: "d" }))))._tag).toBe("UnavailableError");

    state.ms += 10 * 60 * 1000;
    const fresh = await run(store.enroll({ ...request, label: "d" }));
    expect(fresh.enrollmentId).toBeDefined();
    expect((await run(Effect.flip(store.pollEnrollment(second.enrollmentId))))._tag).toBe("NotFoundError");
    const persisted = JSON.parse(readFileSync(persistPath, "utf8")) as { enrollments: Array<{ enrollmentId: string }> };
    expect(persisted.enrollments.map((e) => e.enrollmentId)).toEqual([fresh.enrollmentId]);

    state.ms += 5 * 60 * 1000;
    const active = await run(store.enroll({ ...request, label: "e" }));
    state.ms += 5 * 60 * 1000;
    await run(store.approve(active.userCode, ["read"], human));
    const afterApprove = JSON.parse(readFileSync(persistPath, "utf8")) as {
      enrollments: Array<{ enrollmentId: string }>;
    };
    expect(afterApprove.enrollments.map((e) => e.enrollmentId)).toEqual([active.enrollmentId]);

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

    failNext = true;
    expect(await run(store.whois("100.64.1.11"))).toBeNull();
    expect(calls).toBe(2);
    failNext = false;
    expect(await run(store.whois("100.64.1.11"))).toMatchObject({ kind: "human", instance: "tri@mac" });
    expect(calls).toBe(3);
  });
});
