import { isObj } from "../loose";

const DENIED_STATUSES: ReadonlySet<number> = new Set([401, 403]);
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
const JSON_HEADERS = { "content-type": "application/json" };

export class UnreachableError extends Error {}
export class DeniedError extends Error {}

export async function requestJson(url: string, path: string, init?: RequestInit, onResponse?: (response: Response) => void): Promise<unknown> {
  const method = init?.method ?? "GET";
  const response = await fetch(url, {
    ...init,
    headers: { ...JSON_HEADERS, ...init?.headers },
  }).catch(() => {
    throw new UnreachableError(`${method} ${path}`);
  });
  const failure = `${method} ${path} → ${response.status}`;
  if (GATEWAY_STATUSES.has(response.status)) {
    throw new UnreachableError(failure);
  }
  if (DENIED_STATUSES.has(response.status)) throw new DeniedError(failure);
  if (!response.ok) throw new Error(failure);
  const text = await response.text();
  const result: unknown = text ? JSON.parse(text) : null;
  onResponse?.(response);
  return result;
}

export async function uploadBoardAsset(base: string, file: Blob, mimeType: string): Promise<string | null> {
  try {
    const response = await fetch(`${base}/v1/assets`, {
      method: "POST",
      body: file,
      headers: { "content-type": mimeType },
    });
    const output: unknown = response.ok ? await response.json() : null;
    return isObj(output) && typeof output.url === "string" ? `${base}${output.url}` : null;
  } catch {
    return null;
  }
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random()}`;
}
