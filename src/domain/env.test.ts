import { describe, expect, it } from "vitest";
import { DEFAULT_X_PROFILE_DIR, decodeDeskEnv, isTailnetOrLoopbackIp, normalizeBasePath } from "./env.ts";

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
