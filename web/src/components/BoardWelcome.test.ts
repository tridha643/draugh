// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BoardWelcome } from "./BoardWelcome";

const host = document.createElement("main");
let root: ReturnType<typeof createRoot>;

function render(readonly: boolean, login: boolean) {
  if (login) document.head.append(Object.assign(document.createElement("meta"), { name: "draugh-login" }));
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(BoardWelcome, { readonly, mod: "Ctrl", onAction: vi.fn() })));
}

const starters = () => [...host.querySelectorAll<HTMLElement>(".board-welcome__starter")].map((b) => b.textContent);

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  document.head.querySelector('meta[name="draugh-login"]')?.remove();
  vi.unstubAllGlobals();
});

it("leads with connecting an agent and opens the Account dialog", async () => {
  vi.stubGlobal("fetch", async (path: string) =>
    path === "/auth/me"
      ? Response.json({ instance: "tri@desk", kind: "human", provider: "tailscale" })
      : Response.json({ pending: [], grants: [] }),
  );
  render(false, true);
  expect(starters()[0]).toBe("Connect an agent");
  host.querySelector<HTMLButtonElement>('[data-welcome-action="agent"]')!.click();
  await vi.waitFor(() => expect(host.querySelector("dialog.account-dialog")?.textContent).toContain("No connected agents."));
});

it.each([
  ["a readonly Board", true, true],
  ["a server without sign-in", false, false],
])("leaves out connecting an agent on %s", (_name, readonly, login) => {
  render(readonly, login);
  expect(starters()).not.toContain("Connect an agent");
});
