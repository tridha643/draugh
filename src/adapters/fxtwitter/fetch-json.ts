import { MAX_X_RESPONSE_BYTES } from "../../domain/limits.ts";

const USER_AGENT = "desk-x-hydrator/1.0 (+local-personal-workspace)";

const X_FETCH_TIMEOUT_MS = 10_000;

export interface HttpOutcome {
  readonly status: number;
  readonly payload: unknown;
}

const NETWORK_FAILURE: HttpOutcome = { status: 0, payload: null };

const declaredLengthExceeds = (res: Response, maxBytes: number): boolean =>
  Number(res.headers.get("content-length")) > maxBytes;

const parseOutcome = (status: number, chunks: ReadonlyArray<Uint8Array>, total: number): HttpOutcome => {
  try {
    return { status, payload: JSON.parse(Buffer.concat(chunks, total).toString("utf8")) };
  } catch {
    return { status, payload: null };
  }
};

const readBoundedOutcome = async (res: Response, maxBytes: number): Promise<HttpOutcome> => {
  if (declaredLengthExceeds(res, maxBytes)) {
    await res.body?.cancel();
    return { status: res.status, payload: null };
  }
  const reader = res.body?.getReader();
  if (reader === undefined) return { status: res.status, payload: null };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return parseOutcome(res.status, chunks, total);
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { status: res.status, payload: null };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
};

export const fetchJson = async (doFetch: typeof fetch, url: string): Promise<HttpOutcome> => {
  try {
    const res = await doFetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(X_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { status: res.status, payload: null };
    }
    return await readBoundedOutcome(res, MAX_X_RESPONSE_BYTES);
  } catch {
    return NETWORK_FAILURE;
  }
};
