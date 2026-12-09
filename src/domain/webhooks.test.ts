import { describe, expect, it } from "vitest";
import {
  DEFAULT_SELF_PORTS,
  classifyIp,
  isAllowedResolvedWebhookIp,
  isAllowedWebhookUrl,
  webhookHostOf,
} from "./webhooks.ts";

describe("domain/webhooks classifyIp", () => {
  it("classifies IPv4 loopback, tailnet, private/reserved/metadata, and public addresses", () => {
    expect(classifyIp("127.0.0.1")).toBe("loopback");
    expect(classifyIp("127.255.255.254")).toBe("loopback");
    expect(classifyIp("100.64.0.1")).toBe("tailnet");
    expect(classifyIp("100.127.255.254")).toBe("tailnet");
    expect(classifyIp("100.63.255.255")).toBe("public");
    expect(classifyIp("100.128.0.0")).toBe("public");
    for (const priv of [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.0.1",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
    ]) {
      expect(classifyIp(priv), priv).toBe("private");
    }
    for (const pub of [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "169.253.255.255",
      "169.255.0.1",
      "172.15.255.255",
      "172.32.0.1",
      "192.167.1.1",
      "192.169.1.1",
      "223.255.255.255",
    ]) {
      expect(classifyIp(pub), pub).toBe("public");
    }
  });

  it("classifies IPv6 loopback, Tailscale ULA, link-local, unique-local, multicast, and IPv4-mapped IPv6", () => {
    expect(classifyIp("::1")).toBe("loopback");
    expect(classifyIp("[::1]")).toBe("loopback");
    expect(classifyIp("0:0:0:0:0:0:0:1")).toBe("loopback");
    expect(classifyIp("0::1")).toBe("loopback");
    expect(classifyIp("0::ffff:127.0.0.1")).toBe("loopback");
    expect(classifyIp("[::1")).toBe("invalid");
    expect(classifyIp("::1]")).toBe("invalid");
    expect(classifyIp("x127.0.0.1]")).toBe("invalid");
    expect(webhookHostOf("http://[::1]:9000/hook")).toBe("::1");
    expect(webhookHostOf("https://HOOKS.Example/x")).toBe("hooks.example");
    expect(classifyIp("fd7a:115c:a1e0::1")).toBe("tailnet");
    expect(classifyIp("FD7A:115C:A1E0::abcd")).toBe("tailnet");
    for (const priv of [
      "::",
      "::127.0.0.1",
      "fc00::1",
      "fd00::1",
      "fd7a:115c:a1e1::1",
      "fd7a:115d:a1e0::1",
      "fd7b:115c:a1e0::1",
      "fdff::1",
      "fe80::1",
      "febf::1",
      "ff00::1",
      "ff02::1",
    ]) {
      expect(classifyIp(priv), priv).toBe("private");
    }
    for (const pub of ["2606:2800:220:1:248:1893:25c8:1946", "fbff::1", "fe7f::1", "fec0::1", "0:0:0:0:1::1"]) {
      expect(classifyIp(pub), pub).toBe("public");
    }
    // IPv4-mapped IPv6 in both dotted-quad and canonical WHATWG hex forms.
    expect(classifyIp("::ffff:127.0.0.1")).toBe("loopback");
    expect(classifyIp("::ffff:7f00:1")).toBe("loopback");
    expect(classifyIp("0:0:0:0:0:ffff:7f00:1")).toBe("loopback");
    expect(classifyIp("::ffff:169.254.169.254")).toBe("private");
    expect(classifyIp("::ffff:a9fe:a9fe")).toBe("private");
    expect(classifyIp("::ffff:10.0.0.1")).toBe("private");
    expect(classifyIp("::ffff:100.64.0.1")).toBe("tailnet");
    expect(classifyIp("::ffff:93.184.216.34")).toBe("public");
    expect(classifyIp("0:0:0:0:1:ffff:7f00:1")).toBe("public");
    expect(classifyIp("0:0:0:0:0:fffe:7f00:1")).toBe("public");
    expect(classifyIp("example.com")).toBe("invalid");
    expect(classifyIp("")).toBe("invalid");
  });
});

describe("domain/webhooks isAllowedWebhookUrl", () => {
  it("blocks loopback by default and blocks Draugh self ports even when loopback is allowlisted", () => {
    expect([...DEFAULT_SELF_PORTS]).toEqual([4242, 4243]);
    for (const url of [
      "http://127.0.0.1:4242/auth/approve",
      "http://127.0.0.1:9000/hook",
      "http://127.0.0.2:9000/hook",
      "http://localhost:4242/auth/approve",
      "http://localhost:9000/hook",
      "http://sub.localhost:9000/hook",
      "http://[::1]:4242/auth/approve",
      "http://[::1]:9000/hook",
      "http://[::ffff:127.0.0.1]:9000/hook",
    ]) {
      expect(isAllowedWebhookUrl(url), url).toBe(false);
    }

    const allowLoopback = new Set(["localhost", "sub.localhost", "127.0.0.1", "::1"]);
    expect(isAllowedWebhookUrl("http://127.0.0.1:9000/hook", allowLoopback)).toBe(true);
    expect(isAllowedWebhookUrl("http://localhost:9000/hook", allowLoopback)).toBe(true);
    expect(isAllowedWebhookUrl("http://sub.localhost/hook", allowLoopback)).toBe(true);
    expect(isAllowedWebhookUrl("https://localhost/hook", allowLoopback)).toBe(true);
    expect(isAllowedWebhookUrl("http://[::1]:9000/hook", allowLoopback)).toBe(true);
    // Draugh's own API & sandbox ports are always refused on loopback, even when allowlisted.
    expect(isAllowedWebhookUrl("http://127.0.0.1:4242/auth/approve", allowLoopback)).toBe(false);
    expect(isAllowedWebhookUrl("http://localhost:4243/s/card", allowLoopback)).toBe(false);
    expect(isAllowedWebhookUrl("http://localhost:5050/hook", allowLoopback, new Set([5050]))).toBe(false);
    expect(isAllowedWebhookUrl("http://localhost/hook", allowLoopback, new Set([80]))).toBe(false);
    expect(isAllowedWebhookUrl("https://localhost/hook", allowLoopback, new Set([443]))).toBe(false);
    expect(isAllowedWebhookUrl("http://[::ffff:127.0.0.1]:9000/hook", allowLoopback)).toBe(false);
  });

  it("allows tailnet targets and allowlisted HTTPS DNS names while rejecting private/metadata IP literals", () => {
    for (const url of [
      "http://100.101.1.2/hook",
      "https://agent.tail1234.ts.net/hook",
      "http://[fd7a:115c:a1e0::1]/hook",
    ]) {
      expect(isAllowedWebhookUrl(url), url).toBe(true);
    }

    const hosts = new Set(["hooks.grok.example", "169.254.169.254", "fe80::1", "fc00::1", "8.8.8.8"]);
    expect(isAllowedWebhookUrl("https://hooks.grok.example/r", hosts)).toBe(true);
    expect(isAllowedWebhookUrl("https://HOOKS.GROK.EXAMPLE/r", hosts)).toBe(true);
    expect(isAllowedWebhookUrl("http://hooks.grok.example/r", hosts)).toBe(false);
    expect(isAllowedWebhookUrl("ftp://hooks.grok.example/r", hosts)).toBe(false);
    expect(isAllowedWebhookUrl("nope", hosts)).toBe(false);
    for (const bad of [
      "https://169.254.169.254/latest",
      "https://[::ffff:169.254.169.254]/latest",
      "https://[fe80::1]/r",
      "https://[fc00::1]/r",
      "https://8.8.8.8/r",
    ]) {
      expect(isAllowedWebhookUrl(bad, hosts), bad).toBe(false);
    }
  });
});

describe("domain/webhooks isAllowedResolvedWebhookIp", () => {
  it("enforces public IPs for external hosts, tailnet IPs for *.ts.net, and allowlisted loopback for localhost", () => {
    const allow = new Set(["hooks.grok.example", "localhost", "app.localhost"]);
    expect(isAllowedResolvedWebhookIp("hooks.grok.example", "93.184.216.34", allow)).toBe(true);
    expect(isAllowedResolvedWebhookIp("hooks.grok.example", "2606:2800:220:1:248:1893:25c8:1946", allow)).toBe(true);
    for (const blocked of [
      "127.0.0.1",
      "::1",
      "::ffff:127.0.0.1",
      "169.254.169.254",
      "::ffff:169.254.169.254",
      "10.0.0.1",
      "fe80::1",
      "fc00::1",
      "100.64.0.1",
      "not-an-ip",
    ]) {
      expect(isAllowedResolvedWebhookIp("hooks.grok.example", blocked, allow), blocked).toBe(false);
    }

    expect(isAllowedResolvedWebhookIp("agent.tail1234.ts.net", "100.101.1.2")).toBe(true);
    expect(isAllowedResolvedWebhookIp("agent.tail1234.ts.net", "fd7a:115c:a1e0::1")).toBe(true);
    expect(isAllowedResolvedWebhookIp("agent.tail1234.ts.net", "127.0.0.1")).toBe(false);
    expect(isAllowedResolvedWebhookIp("agent.tail1234.ts.net", "169.254.169.254")).toBe(false);
    expect(isAllowedResolvedWebhookIp("agent.tail1234.ts.net", "93.184.216.34")).toBe(false);

    expect(isAllowedResolvedWebhookIp("localhost", "127.0.0.1", allow)).toBe(true);
    expect(isAllowedResolvedWebhookIp("app.localhost", "::1", allow)).toBe(true);
    expect(isAllowedResolvedWebhookIp("localhost", "127.0.0.1")).toBe(false);
    expect(isAllowedResolvedWebhookIp("localhost", "169.254.169.254", allow)).toBe(false);
  });
});
