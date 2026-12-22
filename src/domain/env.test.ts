import { describe, expect, it } from "vitest";
import { DEFAULT_X_PROFILE_DIR, decodeDeskEnv, isTailnetOrLoopbackIp, normalizeBasePath } from "./env.ts";

const login = (tailscale: string) => JSON.stringify([{ instance: "tri@desk", tailscale, exeDev: "tri@example.org" }]);

describe("domain/env", () => {
  it("defaults to loopback on 4242 with the sandbox on 4243 and tailnet-only access", () => {
    expect(decodeDeskEnv({}, "/srv/desk")).toEqual({
      host: "127.0.0.1",
      port: 4242,
      sandboxPort: 4243,
      boardDir: "/srv/desk/.board",
      tailnetOnly: true,
      webDistDir: "/srv/desk/web/dist",
      xProfileDir: null,
      webhookAllowedHosts: new Set(),
      publicRead: "off",
      basePath: "",
      tailscaleLogins: new Set(),
      tailscaleServe: false,
      exeDevEmails: new Set(),
      trustProxy: false,
      allowedOrigins: [],
    });
  });

  it.each<[string, Record<string, string | undefined>, string]>([
    ["a login with text before it", { DESK_IDENTITIES: login("a,tri@github") }, "Each provider requires unique, full"],
    ["a login with text after it", { DESK_IDENTITIES: login("tri@github,b") }, "Each provider requires unique, full"],
    ["Serve", { DESK_TAILSCALE_SERVE: "true" }, "DESK_IDENTITIES replaces the single-provider settings"],
    ["exe.dev emails", { DESK_EXE_DEV_EMAILS: "a@b" }, "DESK_IDENTITIES replaces the single-provider settings"],
    ["Tailscale logins", { DESK_TAILSCALE_LOGINS: "a@b" }, "DESK_IDENTITIES replaces the single-provider settings"],
    ["another bind", { DESK_HOST: "localhost" }, "Dual access requires loopback and DESK_PUBLIC_READ=off"],
    ["public reads", { DESK_PUBLIC_READ: "full" }, "Dual access requires loopback and DESK_PUBLIC_READ=off"],
    ["no approval address", { DESK_APPROVE_URL: undefined }, "Dual access requires DESK_APPROVE_URL"],
    ["no identities", { DESK_IDENTITIES: undefined }, "Set DESK_IDENTITIES and an absolute"],
    ["empty identities", { DESK_IDENTITIES: "" }, "Set DESK_IDENTITIES and an absolute"],
    ["no socket", { DESK_TAILSCALE_SOCKET: undefined }, "Set DESK_IDENTITIES and an absolute"],
    ["a relative socket", { DESK_TAILSCALE_SOCKET: "serve.sock" }, "Set DESK_IDENTITIES and an absolute"],
    ["nobody", { DESK_IDENTITIES: "[]" }, "DESK_IDENTITIES requires at least one person"],
    ["an approval path", { DESK_APPROVE_URL: "https://app.test/x" }, "DESK_APPROVE_URL must be an HTTPS origin"],
    ["a malformed approval address", { DESK_APPROVE_URL: "app" }, "DESK_APPROVE_URL must be an HTTPS origin"],
    [
      "a shared socket",
      { DESK_MCP_LISTEN: "/run/serve.sock", DESK_MCP_URL: "https://m.test/mcp" },
      "MCP needs its own",
    ],
    ["only an MCP listener", { DESK_MCP_LISTEN: "8001" }, "Set DESK_MCP_LISTEN and DESK_MCP_URL together"],
    ["only an MCP address", { DESK_MCP_URL: "https://m.test/mcp" }, "Set DESK_MCP_LISTEN and DESK_MCP_URL together"],
    ["a malformed MCP address", { DESK_MCP_LISTEN: "8001", DESK_MCP_URL: "m" }, "DESK_MCP_URL must be an HTTPS origin"],
  ])("explains why %s cannot start dual access", (_, change, message) => {
    const env = {
      DESK_TAILSCALE_SOCKET: "/run/serve.sock",
      DESK_IDENTITIES: login("tri@github"),
      DESK_APPROVE_URL: "https://app.test",
    };
    expect(() => decodeDeskEnv({ ...env, ...change }, "/")).toThrow(message);
    const mcp = { DESK_MCP_LISTEN: "/run/mcp.sock", DESK_MCP_URL: "https://m.test/mcp" };
    expect(decodeDeskEnv({ ...env, ...mcp }, "/").remoteMcp).toEqual({
      listen: "/run/mcp.sock",
      url: "https://m.test/mcp",
    });
  });

  it("uses the x-bookmarks profile only when it exists, an explicit dir, or none when DESK_X_PROFILE_DIR is empty", () => {
    const has = (path: string) => path === DEFAULT_X_PROFILE_DIR;
    expect(decodeDeskEnv({}, "/srv/desk", has).xProfileDir).toBe(DEFAULT_X_PROFILE_DIR);
    expect(decodeDeskEnv({}, "/srv/desk", () => false).xProfileDir).toBeNull();
    expect(decodeDeskEnv({ DESK_X_PROFILE_DIR: "data/x" }, "/srv/desk", has).xProfileDir).toBe("/srv/desk/data/x");
    expect(decodeDeskEnv({ DESK_X_PROFILE_DIR: " " }, "/srv/desk", has).xProfileDir).toBeNull();
  });

  it("only accepts explicit Serve flags", () => {
    const serve = (flag: string) => decodeDeskEnv({ DESK_TAILSCALE_SERVE: flag }, "/").tailscaleServe;
    expect(serve("true")).toBe(true);
    expect(serve("false")).toBe(false);
    expect(serve("0")).toBe(false);
    expect(() => serve("")).toThrow();
  });

  it("trusts one proxy identity header at a time", () => {
    const raw = { DESK_EXE_DEV_EMAILS: " Owner@Example.org, " };
    expect(decodeDeskEnv(raw, "/")).toMatchObject({ exeDevEmails: new Set(["owner@example.org"]), trustProxy: true });
    expect(decodeDeskEnv({ ...raw, DESK_TRUST_PROXY: "0" }, "/").trustProxy).toBe(false);
    expect(() => decodeDeskEnv({ ...raw, DESK_TAILSCALE_SERVE: "1" }, "/")).toThrow(/not both/);
  });

  it("requires an unambiguous private route and explicit identities for simultaneous access", () => {
    const person = { instance: "tri@desk", tailscale: "TRI@github", exeDev: "me@example.org" };
    const env = {
      DESK_TAILSCALE_SOCKET: "/run/draugh/serve.sock",
      DESK_IDENTITIES: JSON.stringify([person]),
      DESK_APPROVE_URL: "https://vm.exe.xyz/",
    };
    const parsed = decodeDeskEnv(env, "/");
    expect(parsed.tailscaleLogins).toEqual(new Map([["tri@github", person.instance]]));
    expect(parsed.exeDevEmails).toEqual(new Map([["me@example.org", person.instance]]));
    expect(parsed.approvalOrigin).toBe("https://vm.exe.xyz");
    expect(parsed.trustProxy).toBe(true);
    for (const invalid of [
      { DESK_IDENTITIES: "[]" },
      { DESK_IDENTITIES: "" },
      { DESK_TAILSCALE_SOCKET: "relative" },
      { DESK_MCP_LISTEN: env.DESK_TAILSCALE_SOCKET, DESK_MCP_URL: "https://desk/mcp" },
      { DESK_PUBLIC_READ: "full" },
      { DESK_HOST: "100.64.0.2" },
      { DESK_TAILSCALE_SERVE: "1" },
      { DESK_APPROVE_URL: "http://vm.exe.xyz" },
      { DESK_APPROVE_URL: "" },
      { DESK_APPROVE_URL: undefined },
      { DESK_IDENTITIES: JSON.stringify([{ ...person, tailscale: "tri" }]) },
      { DESK_IDENTITIES: JSON.stringify([person, { ...person, tailscale: "tri@github", instance: "other@desk" }]) },
      {
        DESK_IDENTITIES: JSON.stringify([
          person,
          { ...person, tailscale: "other@github", exeDev: "other@example.org" },
        ]),
      },
    ])
      expect(() => decodeDeskEnv({ ...env, ...invalid }, "/")).toThrow();
  });

  it("pairs the optional MCP listener with a clean HTTPS endpoint", () => {
    const url = "https://desk.ts.net:8443/mcp";
    const config = (listen?: string, endpoint?: string) =>
      decodeDeskEnv({ DESK_MCP_LISTEN: listen, DESK_MCP_URL: endpoint }, "/").remoteMcp;
    expect(config()).toBeUndefined();
    expect(config("8181", url)).toEqual({ listen: 8181, url });
    expect(config("/run/private/mcp.sock", url)).toEqual({ listen: "/run/private/mcp.sock", url });
    expect(() => config("8181")).toThrow();
    expect(() => config(undefined, url)).toThrow();
    expect(() => config("relative.sock", url)).toThrow();
    for (const bad of ["http://desk/mcp", "https://user:pass@desk/mcp", url + "?key=no", url + "/", "https://desk"])
      expect(() => config("8181", bad)).toThrow();
  });

  it("parses explicit overrides relative to the project root", () => {
    const env = decodeDeskEnv(
      {
        DESK_HOST: " 100.101.102.103 ",
        DESK_PORT: "8080",
        DESK_SANDBOX_PORT: "8081",
        DESK_BOARD_DIR: "data/board",
        DESK_TAILNET_ONLY: "0",
        DESK_WEB_DIST_DIR: "/opt/web",
        DESK_X_PROFILE_DIR: "/opt/x",
        DESK_WEBHOOK_ALLOWED_HOSTS: " Hooks.Grok.example , ,api.cursor.example",
        DESK_PUBLIC_READ: "board",
        DESK_BASE_PATH: "draugh/",
        DESK_TAILSCALE_LOGINS: " Tri@Example.org, ",
        DESK_TAILSCALE_SERVE: "1",
        DESK_TRUST_PROXY: "true",
        DESK_ALLOWED_ORIGINS:
          " https://embed.example/path , http://localhost:5173 , javascript:alert(1) , https://embed.example ",
      },
      "/srv/desk",
    );
    expect(env).toEqual({
      host: "100.101.102.103",
      port: 8080,
      sandboxPort: 8081,
      boardDir: "/srv/desk/data/board",
      tailnetOnly: false,
      webDistDir: "/opt/web",
      xProfileDir: "/opt/x",
      webhookAllowedHosts: new Set(["hooks.grok.example", "api.cursor.example"]),
      publicRead: "board",
      basePath: "/draugh",
      tailscaleLogins: new Set(["tri@example.org"]),
      tailscaleServe: true,
      exeDevEmails: new Set(),
      trustProxy: true,
      allowedOrigins: ["https://embed.example", "http://localhost:5173"],
    });
    expect(decodeDeskEnv({ DESK_TRUST_PROXY: "1" }, "/").trustProxy).toBe(true);
    expect(decodeDeskEnv({ DESK_TRUST_PROXY: "0" }, "/").trustProxy).toBe(false);
    expect(decodeDeskEnv({ DESK_TRUST_PROXY: "false" }, "/").trustProxy).toBe(false);
    expect(decodeDeskEnv({ DESK_PUBLIC_READ: "full" }, "/").publicRead).toBe("full");
    expect(decodeDeskEnv({ DESK_TAILNET_ONLY: "1" }, "/").tailnetOnly).toBe(true);
    expect(decodeDeskEnv({ DESK_TAILNET_ONLY: "true" }, "/").tailnetOnly).toBe(true);
    expect(decodeDeskEnv({ DESK_TAILNET_ONLY: "false" }, "/").tailnetOnly).toBe(false);
  });

  it("rejects wildcard binds, bad ports, and unknown booleans", () => {
    expect(() => decodeDeskEnv({ DESK_HOST: "0.0.0.0" }, "/")).toThrow(/wildcard/);
    expect(() => decodeDeskEnv({ DESK_HOST: "::" }, "/")).toThrow(/wildcard/);
    expect(() => decodeDeskEnv({ DESK_HOST: "[::]" }, "/")).toThrow(/wildcard/);
    expect(() => decodeDeskEnv({ DESK_PORT: "0" }, "/")).toThrow();
    expect(() => decodeDeskEnv({ DESK_PORT: "65536" }, "/")).toThrow();
    expect(() => decodeDeskEnv({ DESK_PORT: "42.5" }, "/")).toThrow();
    expect(() => decodeDeskEnv({ DESK_SANDBOX_PORT: "http" }, "/")).toThrow();
    expect(() => decodeDeskEnv({ DESK_TAILNET_ONLY: "yes" }, "/")).toThrow();
    expect(() => decodeDeskEnv({ DESK_PUBLIC_READ: "all" }, "/")).toThrow();
    expect(decodeDeskEnv({ DESK_PORT: "65535" }, "/").port).toBe(65_535);
    expect(decodeDeskEnv({ DESK_PORT: "1" }, "/").port).toBe(1);
  });

  it("admits loopback, Tailscale CGNAT, and the Tailscale ULA only", () => {
    for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "100.64.0.1", "100.127.255.254", "::ffff:100.100.1.1"]) {
      expect(isTailnetOrLoopbackIp(ip)).toBe(true);
    }
    expect(isTailnetOrLoopbackIp(" FD7A:115C:A1E0::1 ")).toBe(true);
    expect(isTailnetOrLoopbackIp("fd7a:115c:a1e0:ab12:4843:cd96:6258:b240")).toBe(true);
    expect(isTailnetOrLoopbackIp("fd7a:115c:a1e0::ffff:100.64.0.1")).toBe(true);
    for (const ip of [
      "100.63.255.255",
      "100.128.0.1",
      "101.64.0.1",
      "10.0.0.1",
      "192.168.1.10",
      "127.0.0.2",
      "0.0.0.0",
      "::ffff:10.0.0.1",
      "fd7a:115c:a1e1::1",
      "fd7a:115c:a1e0:zz::1",
      "2001:db8::1",
      "1:fd7a:115c:a1e0::1",
      "100",
      "",
    ]) {
      expect(isTailnetOrLoopbackIp(ip)).toBe(false);
    }
  });

  it("normalizes a public base path to one leading slash and no trailing slash", () => {
    expect(normalizeBasePath(undefined)).toBe("");
    expect(normalizeBasePath("")).toBe("");
    expect(normalizeBasePath("/")).toBe("");
    expect(normalizeBasePath(" // ")).toBe("");
    expect(normalizeBasePath("/u/tri")).toBe("/u/tri");
    expect(normalizeBasePath(" u/tri// ")).toBe("/u/tri");
  });
});
