// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AccountButton, LoginGate } from "./LoginGate";

const identity = { instance: "tri@desk", kind: "human", provider: "tailscale" };
const pending = {
  instance: "cli@vm",
  host: "vm",
  requestedScopes: ["read", "write", "edit"],
  userCode: "TEST-1234",
  expiresAt: "2026-12-20T12:00:00Z",
};
const host = document.createElement("main");
let root: ReturnType<typeof createRoot>;

function open(path: string, board: ReactNode = "Board contents") {
  window.history.replaceState(null, "", path);
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(LoginGate, { children: board })));
}

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  document.head.querySelector('meta[name="draugh-login"]')?.remove();
  delete window.__DRAUGH_BASE_PATH__;
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows the signed-in account, Board and device instructions without loading the canvas", async () => {
  window.__DRAUGH_BASE_PATH__ = "/desk";
  const fetch = vi.fn(async (path: string) => {
    if (path === "/desk/auth/me") return Response.json({ ...identity, provider: "exe.dev" });
    if (path === "/desk/auth/grants") return Response.json({ grants: [{ instance: "bot@mac", scopes: ["read"] }] });
    return Response.json({ pending: [pending] });
  });
  vi.stubGlobal("fetch", fetch);
  open("/desk/login/");
  await vi.waitFor(() => expect(host.textContent).toContain("bot@mac"));
  expect(host.textContent).toContain("tri@desk via exe.dev");
  expect(host.textContent).toContain("cli@vm");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/desk/");
  expect(host.querySelector(".copy-item")?.textContent).toBe(`${location.origin}/desk/mcp/enroll`);
  expect(host.textContent).not.toContain("Board contents");
  expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/desk/auth/me", "/desk/auth/pending", "/desk/auth/grants"]);
});

it.each(["/login", "/approve"])(
  "reviews one code at %s and grants only the displayed scopes on click",
  async (path) => {
    const calls: Array<[string, RequestInit]> = [];
    let approved = false;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      calls.push([path, init]);
      if (path === "/auth/me") return Response.json(identity);
      if (path === "/auth/grants") return Response.json({ grants: [] });
      if (path === "/auth/pending")
        return Response.json({
          pending: approved ? [] : [pending, { ...pending, instance: "different@vm", userCode: "DIFF-5678" }],
        });
      approved = true;
      return Response.json({});
    });
    open(path + "?code=TEST-1234");
    await vi.waitFor(() => expect(host.textContent).toContain("cli@vm"));
    expect(host.textContent).not.toContain("different@vm");
    expect(host.textContent).not.toContain("Board contents");
    expect(approved).toBe(false);
    host.querySelector<HTMLButtonElement>(".account-primary")!.click();
    await vi.waitFor(() => expect(host.textContent).toContain("Approved."));
    expect(calls.filter(([, init]) => init.method === "POST")).toEqual([
      ["/auth/approve", expect.objectContaining({ body: JSON.stringify({ userCode: "TEST-1234", scopes: ["read"] }) })],
    ]);
  },
);

it("returns from exe.dev passkey sign-in to the same approval without forwarding arbitrary parameters", async () => {
  window.__DRAUGH_BASE_PATH__ = "/desk";
  vi.stubGlobal("location", new URL("https://vm.exe.xyz:8000/desk/login?code=TEST-1234&key=private&redirect=//other"));
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  open("/desk/login?code=TEST-1234&key=private&redirect=//other");
  await vi.waitFor(() => expect(host.textContent).toContain("Sign in with passkey"));
  const link = new URL(host.querySelector("a")!.getAttribute("href")!, location.origin);
  expect(link.pathname).toBe("/__exe.dev/login");
  expect(link.searchParams.get("redirect")).toBe("/desk/login?code=TEST-1234");
  expect(host.textContent).not.toContain("Board contents");
});

it("opens the Board without asking who is signed in, and asks only when Account opens", async () => {
  const tag = document.createElement("meta");
  tag.name = "draugh-login";
  document.head.append(tag);
  const fetch = vi.fn(async (path: string) =>
    path === "/auth/me" ? Response.json(identity) : Response.json({ pending: [], grants: [] }),
  );
  vi.stubGlobal("fetch", fetch);
  open("/", accountButton());
  window.dispatchEvent(new Event("focus"));
  expect(fetch).not.toHaveBeenCalled();
  button("Account").click();
  await vi.waitFor(() => expect(host.textContent).toContain("tri@desk via Tailscale"));
});

it("explains a refused account inside the Account dialog and lets you close it", async () => {
  const tag = document.createElement("meta");
  tag.name = "draugh-login";
  document.head.append(tag);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  open("/", accountButton());
  button("Account").click();
  await vi.waitFor(() => expect(host.textContent).toContain("Check your Draugh access"));
  button("Close").click();
  await vi.waitFor(() => expect(host.textContent).toBe("Account"));
});

it("changes the theme from the Account dialog, even when the account is refused", async () => {
  const tag = document.createElement("meta");
  tag.name = "draugh-login";
  document.head.append(tag);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  const onPalette = vi.fn();
  open("/", accountButton(onPalette));
  button("Account").click();
  await vi.waitFor(() => expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe("Night Indigo"));
  button("Claude").click();
  expect(onPalette).toHaveBeenCalledWith("claude");
});

it("offers only the theme on a server without sign-in", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  open("/", accountButton());
  button("Theme").click();
  await vi.waitFor(() => expect(host.querySelectorAll('[role="radio"]')).toHaveLength(5));
  expect(fetch).not.toHaveBeenCalled();
});

const accountButton = (onPalette = vi.fn()) => createElement(AccountButton, { palette: "night", onPalette });
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
const url = "https://desk.ts.net:8443/mcp";

function connectFixture(provider: string, post: () => Response) {
  const posts: unknown[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (init.method === "POST") {
      posts.push([path, JSON.parse(String(init.body))]);
      return post();
    }
    if (path === "/auth/me")
      return Response.json({ ...identity, provider, mcpUrl: provider === "cloudflare" ? undefined : url });
    if (path === "/auth/pending") return Response.json({ pending: [pending] });
    if (path === "/auth/grants") return Response.json({ grants: [] });
    throw new Error("unexpected request");
  });
  open("/login");
  return posts;
}

const token = "drg_private";
const grant = { instance: "instinct@phone", token, approvedAt: "v1", scopes: ["read"], apiOnly: true };

it.each(["exe.dev", "tailscale", "cloudflare"])(
  "hands off a Vault login and a secret-free message on %s",
  async (provider) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const remoteMcp = provider !== "cloudflare";
    const posts = connectFixture(provider, () => Response.json({ ...grant, remoteMcp }));
    await vi.waitFor(() => expect(button("Create Instinct token")).toBeDefined());
    expect(posts).toEqual([]);
    button("Create Instinct token").click();
    await vi.waitFor(() => expect(button("Copy message")).toBeDefined());
    expect(posts).toEqual([
      ["/auth/grants", { instance: grant.instance, write: false, edit: false, apiOnly: true, remoteMcp }],
    ]);
    expect(writeText).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe(token);
    expect(host.textContent).not.toContain(token);
    expect(host.textContent).toContain("Agent’s computer");
    expect(host.querySelector('a[target="_blank"]')?.getAttribute("href")).toBe("https://app.instinct.com/vault");
    button("Copy token").click();
    button("Copy message").click();
    expect(writeText.mock.calls[0]?.[0]).toBe(token);
    const prompt = writeText.mock.calls[1]?.[0];
    expect(prompt).toContain(remoteMcp ? "https://desk.ts.net:8443/agent" : location.origin);
    expect(prompt).toContain("GET /auth/me");
    expect(prompt).toContain("GET /v1/board");
    expect(prompt).not.toMatch(/drg_private|invite|approveUrl|mcp|auth\/connect|cli /i);
    button("Done").click();
    await vi.waitFor(() => expect(host.querySelector('input[type="password"]')).toBeNull());
    button("Copy message").click();
    expect(writeText.mock.calls[2]?.[0]).toBe(prompt);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    button("Replace Instinct token").click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(posts).toHaveLength(1);
    confirm.mockReturnValue(true);
    button("Replace Instinct token").click();
    expect(posts[1]).toEqual(["/auth/grants", expect.objectContaining({ replace: "v1" })]);
  },
);

it("keeps read on, supports edit without write and hides a failed handoff", async () => {
  const posts = connectFixture("tailscale", () => new Response(null, { status: 409 }));
  await vi.waitFor(() => expect(button("Create Instinct token")).toBeDefined());
  const [read, write, edit] = host.querySelectorAll<HTMLInputElement>('[aria-label="Agent permissions"] input');
  expect(read?.checked && read.disabled).toBe(true);
  expect(write?.checked).toBe(false);
  expect(edit?.checked).toBe(false);
  flushSync(() => edit!.click());
  button("Create Instinct token").click();
  await vi.waitFor(() => expect(host.textContent).toContain("token changed"));
  expect(posts).toEqual([["/auth/grants", expect.objectContaining({ write: false, edit: true })]]);
  expect(button("Copy message")).toBeUndefined();
});

it("warns before pasting if copying the message failed", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("blocked")) } });
  connectFixture("exe.dev", () => Response.json({ ...grant, remoteMcp: true }));
  await vi.waitFor(() => expect(button("Create Instinct token")).toBeDefined());
  button("Create Instinct token").click();
  await vi.waitFor(() => expect(button("Copy message")).toBeDefined());
  button("Copy message").click();
  await vi.waitFor(() => expect(host.textContent).toContain("clipboard may still contain the token"));
  expect(host.textContent).not.toContain(token);
});

function chooseConnector(client: string, label: string) {
  const select = host.querySelector("select")!;
  select.value = client;
  flushSync(() => select.dispatchEvent(new Event("change", { bubbles: true })));
  const input = host.querySelector<HTMLInputElement>('[aria-label="Agent identity"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, label);
  flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
}

it.each(["exe.dev", "tailscale", "cloudflare"])(
  "sets up a named Grok connector on %s without putting credentials in its draft",
  async (provider) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const remoteMcp = provider !== "cloudflare";
    const instance = "grok@review";
    const posts = connectFixture(provider, () =>
      Response.json({ instance, remoteMcp, token, approvedAt: "v1", scopes: ["read"] }),
    );
    await vi.waitFor(() => expect(button("Create token")).toBeDefined());
    chooseConnector("grok", "Review");
    expect(host.textContent).toContain("Every Bot");
    expect(host.textContent).toContain(instance);
    expect(host.textContent).not.toContain("Allow remote access");
    button("Create token").click();
    await vi.waitFor(() => expect(button("Copy Authorization value")).toBeDefined());
    expect(posts).toEqual([["/auth/grants", { instance, remoteMcp, write: false, edit: false }]]);
    expect(host.textContent).toContain(remoteMcp ? url : location.origin + "/mcp");
    expect(host.textContent).not.toContain(token);
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe(token);
    const link = new URL(host.querySelector('a[href^="grokbot:"]')!.getAttribute("href")!);
    expect(link.searchParams.get("text")).toContain("get_identity");
    expect(link.searchParams.get("text")).toContain(instance);
    expect(link.href).not.toContain(token);
    expect(writeText).not.toHaveBeenCalled();
    button("Copy Authorization value").click();
    expect(writeText).toHaveBeenCalledWith("Bearer " + token);
  },
);

it("resets permissions and remote access when switching to a dedicated T3 entry", async () => {
  const instance = "t3@review";
  const posts = connectFixture("tailscale", () =>
    Response.json({ instance, token, approvedAt: "v1", scopes: ["read"] }),
  );
  await vi.waitFor(() => expect(button("Create token")).toBeDefined());
  chooseConnector("other", "other@desk");
  const checks = host.querySelectorAll<HTMLInputElement>('form input[type="checkbox"]');
  flushSync(() => checks[1]!.click());
  flushSync(() => checks[3]!.click());
  expect(checks[1]?.checked && checks[3]?.checked).toBe(true);
  chooseConnector("t3", "review");
  button("Create token").click();
  await vi.waitFor(() => expect(button("Copy Authorization value")).toBeDefined());
  expect(posts).toEqual([["/auth/grants", { instance, remoteMcp: false, write: false, edit: false }]]);
  expect(host.textContent).toContain(location.origin + "/mcp");
  expect(host.textContent).toContain("Threads using that entry share its identity");
  expect(host.querySelector('a[href^="grokbot:"]')).toBeNull();
});

it("requires a remote endpoint for Grok while allowing private MCP tokens", async () => {
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(path === "/auth/me" ? identity : { grants: [], pending: [] }),
  );
  open("/login");
  await vi.waitFor(() => expect(button("Create token")).toBeDefined());
  chooseConnector("grok", "review");
  expect(button("Create token").disabled).toBe(true);
  expect(host.textContent).toContain("public HTTPS MCP URL");
  chooseConnector("t3", "review");
  expect(button("Create token").disabled).toBe(false);
});

function reviewFixture(client: { name: string; redirect: string }, grants: unknown[]) {
  const redirected = Promise.withResolvers<string>();
  const replace = vi.fn((url: string) => redirected.resolve(url));
  vi.stubGlobal("location", { pathname: "/login", search: "?oauth=signed", replace });
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/auth/me") return Response.json({ ...identity, oauth: true });
    if (path === "/auth/grants") return Response.json({ grants });
    expect(path).toBe("/auth/oauth");
    const data = JSON.parse(String(init.body));
    requests.push(data);
    return Response.json(
      data.action === "review"
        ? { ...client, label: "review", scopes: ["read", "edit"] }
        : { redirect: client.redirect + "?code=single-use" },
    );
  });
  open("/login?oauth=signed");
  const name = (value: string) => {
    const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  };
  return { replace, redirected: redirected.promise, requests, name };
}

it("reviews the registered callback and scopes, then returns only the authorization code to Grok", async () => {
  const redirect = "https://connector.example/callback";
  const { replace, redirected, requests, name } = reviewFixture({ name: "Grok Bot", redirect }, []);
  await vi.waitFor(() => expect(host.textContent).toContain(redirect));
  expect(requests).toEqual([{ action: "review", request: "signed" }]);
  expect(host.textContent).toContain("connector.example wants access");
  expect(host.textContent).toContain("suggests “review”");
  expect(host.querySelector<HTMLInputElement>('input[type="text"]')?.value, "a prefilled identity would make a phishing link one click").toBe("grok@");
  button("Approve").click();
  expect(requests).toHaveLength(1);
  name("grok@review");
  const [read, write, edit] = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(read?.disabled && read.checked).toBe(true);
  expect(write?.disabled).toBe(true);
  expect(edit?.checked).toBe(false);
  expect(replace).not.toHaveBeenCalled();
  flushSync(() => edit!.click());
  button("Approve").click();
  expect(await redirected).toBe(redirect + "?code=single-use");
  expect(replace).toHaveBeenCalledWith(redirect + "?code=single-use");
  expect(requests[1]).toEqual({
    action: "approve",
    request: "signed",
    instance: "grok@review",
    scopes: ["read", "edit"],
  });
});

it("names the connection being replaced and sends the version the owner saw", async () => {
  const redirect = "http://localhost:4100/callback";
  const grant = { instance: "claude@laptop", approvedAt: "v1", scopes: ["read"], approvedBy: "tri@desk" };
  const { requests, name } = reviewFixture({ name: "Claude Code", redirect }, [grant]);
  await vi.waitFor(() => expect(host.textContent).toContain("An app on this computer wants access"));
  name(grant.instance);
  expect(host.textContent).toContain("current token stops working");
  button("Replace claude@laptop").click();
  await vi.waitFor(() => expect(requests[1]).toMatchObject({ instance: grant.instance, replace: "v1" }));
});

it("offers a URL-only OAuth connection without issuing credentials", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(path === "/auth/me" ? { ...identity, oauth: true, mcpUrl: url } : { pending: [], grants: [] }),
  );
  open("/login");
  await vi.waitFor(() => expect(button(url)).toBeDefined());
  button(url).click();
  expect(writeText).toHaveBeenCalledWith(url);
  await vi.waitFor(() => expect(host.textContent).toContain("Copied MCP URL"));
  button(`claude mcp add --transport http draugh ${url}`).click();
  expect(writeText).toHaveBeenLastCalledWith(`claude mcp add --transport http draugh ${url}`);
  expect(host.textContent).toContain("Leave the headers and OAuth credentials blank");
});

it("shows selectable text when copying an item fails", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("blocked")) } });
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(path === "/auth/me" ? { ...identity, oauth: true, mcpUrl: url } : { pending: [], grants: [] }),
  );
  open("/login");
  await vi.waitFor(() => expect(button(url)).toBeDefined());
  button(url).click();
  await vi.waitFor(() => expect(host.querySelector("pre")?.textContent).toBe(url));
  expect(host.textContent).toContain("Select the text above");
  expect(document.activeElement).toBe(host.querySelector("pre"));
});
