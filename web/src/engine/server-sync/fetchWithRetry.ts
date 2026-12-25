const RETRY_MS = [1_000, 4_000, 12_000];
export const MAX_RETRIES = RETRY_MS.length;

// why: the random part spreads out Cards that failed together, so they do not all ask again at once.
export function retryDelay(failures: number): number | undefined {
  const base = RETRY_MS[failures - 1];
  return base && base * (1 + Math.random());
}

const isPassing = (status: number): boolean => status >= 500 || status === 429 || status === 408;

export async function fetchWithRetry(url: string, signal: AbortSignal): Promise<Response | null> {
  for (let failures = 1; ; failures++) {
    const res = await fetch(url, { signal }).catch(() => null);
    if (res?.ok) return res;
    const delay = retryDelay(failures);
    if (signal.aborted || delay === undefined || (res && !isPassing(res.status))) return null;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
