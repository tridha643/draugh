import { Schema } from "effect";
import { uniqueHexBoard } from "../domain/hex.ts";
import { BoardId } from "../domain/workspace.ts";
import type { CliIo } from "./cli-context.ts";
import { matchesTitle, type readCapture } from "./hex-bundle.ts";

const workspace = Schema.decodeUnknownSync(
  Schema.Struct({
    boards: Schema.Array(
      Schema.Struct({
        id: BoardId,
        name: Schema.String,
        generation: Schema.optionalKey(Schema.String),
        settled: Schema.Boolean,
      }),
    ),
  }),
);
const receipt = Schema.is(Schema.Struct({ seq: Schema.Int, count: Schema.Int, markIds: Schema.Array(Schema.String) }));

export const relayRemote = (io: CliIo, base: string) => {
  const request = (path: string, init?: RequestInit) =>
    io.fetchImpl(base + path, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([io.signal, AbortSignal.timeout(30000)]),
    });
  const destination = async (source: { board: string } | Capture): Promise<Target | null> => {
    const response = await request("/v1/workspace");
    if (!response.ok) throw new Error(`Workspace HTTP ${response.status}`);
    const { boards } = workspace(await response.json());
    const id = "board" in source ? source.board : boards.find((b) => matchesTitle(source, b.name))?.id;
    const selected = id && uniqueHexBoard(boards, id);
    if (!selected) return null;
    return { board: selected.id, boardName: selected.name, generation: selected.generation ?? null };
  };
  return {
    destination,
    async send(board: string, body: string) {
      const response = await request(`/v1/feedback/hex?board=${board}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      if (response.status >= 500 || [408, 429].includes(response.status)) throw new Error("Retry delivery");
      if (!response.ok) return response.status;
      if (!receipt(await response.json())) throw new Error("Missing receipt");
      return 0;
    },
  };
};

export type Capture = Awaited<ReturnType<typeof readCapture>>;
export interface Target {
  readonly board: string;
  readonly boardName: string;
  readonly generation: string | null;
}
