import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { text } from "node:stream/consumers";
import { Schema } from "effect";
import { IngestXRequest, PutCardRequest } from "../domain/api.ts";
import { parseCardId, type CardId } from "../domain/board-ids.ts";
import type { CardKind } from "../domain/card-meta.ts";
import type { BoardClient, CliBoard } from "../ports/client.ts";
import { NotFoundError } from "../ports/errors.ts";
import { markLine } from "./mark-commands.ts";
import { type BoardCtx, printJson, type CliIo, type RuntimeCtx, CLI_CALLER, type CliCommands } from "./cli-context.ts";
import { usageError, optionalField } from "./cli-args.ts";
import { withBoard } from "./board-target.ts";
import { withRuntime } from "./desk-runtime.ts";

const boardSummary = (view: typeof CliBoard.Type): ReadonlyArray<string> => [
  `head ${view.head ?? "(none)"} · seq ${view.seq} · palette ${view.palette}`,
  `cards (${view.cards.length})`,
  ...view.cards.map((card) => `  ${card.id}  ${card.kind}  v${card.rev}  ${card.title}`),
  `open marks (${view.openMarks.length})`,
  ...view.openMarks.map((mark) => `  ${markLine(mark)}`),
];

const board = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const view = await client.snapshot();
  if (cli.booleans.has("json")) return printJson(io, view);
  io.log(boardSummary(view).join("\n"));
  return 0;
};

const requireCardId = (raw: string | undefined): CardId => {
  const id = raw === undefined ? null : parseCardId(raw);
  if (id === null) throw usageError(`Not a valid card id: ${raw ?? "(missing)"}`);
  return id;
};

const read = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const id = requireCardId(cli.pos[0]);
  const card = await client.getCard(id, cli.booleans.has("raw"));
  if (card === null) throw new NotFoundError({ message: `Card ${id} not found. Run draugh board to list card ids.` });
  io.log(`X-Desk-Base-Version: ${card.baseVersion}`);
  io.log(card.content);
  if (card.truncated) io.log(`(truncated at ${card.content.length} of ${card.totalBytes} bytes; pass --raw)`);
  return 0;
};

const KIND_BY_EXT: ReadonlyMap<string, CardKind> = new Map([
  [".html", "html"],
  [".htm", "html"],
  [".md", "md"],
  [".diff", "diff"],
  [".patch", "diff"],
  [".glsl", "shader"],
  [".frag", "shader"],
]);

const currentBase = async (client: BoardClient, id: CardId): Promise<string | null> =>
  (await client.getCard(id))?.baseVersion ?? null;

const cardContent = (io: CliIo, file: string): Promise<string> =>
  file === "-" ? text(io.stdin) : Promise.resolve(readFileSync(file, "utf8"));

const put = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const id = requireCardId(cli.pos[0]);
  const file = cli.pos[1];
  if (file === undefined) throw usageError("Usage: draugh put <card-id> <file|-> [-m msg]");
  const req = Schema.decodeUnknownSync(PutCardRequest)({
    kind: cli.values.get("kind") ?? KIND_BY_EXT.get(extname(file).toLowerCase()) ?? "md",
    content: await cardContent(io, file),
    baseVersion: cli.values.get("base") ?? (await currentBase(client, id)),
    idempotencyKey: cli.values.get("key") ?? randomUUID(),
    ...optionalField("commitMessage", cli.values.get("message")),
    ...optionalField("title", cli.values.get("title")),
    ...optionalField("kits", cli.values.get("kits")?.split(",")),
  });
  return printJson(io, await client.putCard(id, req));
};

const ingest = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
  const req = Schema.decodeUnknownSync(IngestXRequest)({
    refs: cli.pos,
    includeThreads: cli.booleans.has("threads"),
    idempotencyKey: cli.values.get("key") ?? randomUUID(),
  });
  return printJson(io, await handlers.ingestX(req, CLI_CALLER));
};

export const CARD_COMMANDS: CliCommands = [
  ["board", withBoard(board)],
  ["ls", withBoard(board)],
  ["read", withBoard(read)],
  ["put", withBoard(put)],
  ["ingest", withRuntime(ingest)],
];
