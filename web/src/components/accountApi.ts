import { apiBase } from "../host";

export type Identity = {
  oauth?: boolean;
  mcpUrl?: string;
  instance: string;
  kind: "human" | "agent";
  provider: string;
  scopes: string[];
};

export async function authRequest(path: string, data?: unknown) {
  const response = await fetch(`${apiBase()}/auth/${path}`, {
    cache: "no-store",
    ...(data === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  });
  if (response.status === 401) window.dispatchEvent(new Event("draugh:unauthorized"));
  if (response.status === 400 && path === "oauth")
    throw new Error("Check the identity or restart authentication in the MCP client.");
  if (response.status === 409 && path === "oauth")
    throw new Error("This identity changed or is reserved. Reload to review it, or choose another name.");
  if (response.status === 409) throw new Error("Reserved identity or token changed. Refresh and check the agent name.");
  if (!response.ok)
    throw new Error(
      response.status === 404 ? "This request is no longer pending." : "Couldn’t update access. Try again.",
    );
  return response.json();
}
