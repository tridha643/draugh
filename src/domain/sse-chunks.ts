import { MAX_SSE_FRAME_BYTES } from "./limits.ts";

const assertSseSize = (text: string, maxBytes: number): void => {
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new Error(`SSE frame exceeds ${maxBytes} byte limit`);
  }
};

interface SseChunkSplit {
  readonly frames: ReadonlyArray<string>;
  readonly pending: string;
}

export const splitSseChunk = (
  pending: string,
  chunk: string,
  maxBytes: number = MAX_SSE_FRAME_BYTES,
): SseChunkSplit => {
  const parts = (pending + chunk).split("\n\n");
  const nextPending = String(parts.pop());
  assertSseSize(nextPending, maxBytes);
  for (const frame of parts) assertSseSize(frame, maxBytes);
  return { frames: parts, pending: nextPending };
};
