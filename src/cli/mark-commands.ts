import { Schema } from "effect";
import { AckMarkRequest } from "../domain/api.ts";
import { parseMarkId } from "../domain/board-ids.ts";
import type { CliMark, CliMarkPage } from "../ports/client.ts";
import { NotFoundError } from "../ports/errors.ts";
import { type LocalCtx, printJson, type BoardCtx, type CliCommands } from "./cli-context.ts";
import { numFlag, usageError, optionalField } from "./cli-args.ts";
import { withBoard } from "./board-target.ts";

export const markLine = (mark: typeof CliMark.Type): string =>
  `${mark.id}  ${mark.status}  ${mark.target.cardId ?? "-"}  ${mark.text.replace(/\s+/g, " ")}`;

const printMarks = async ({ cli, io }: LocalCtx, page: typeof CliMarkPage.Type): Promise<number> => {
  if (cli.booleans.has("json")) return printJson(io, page);
  const fallback = [...page.items.map(markLine), `nextSeq ${page.nextSeq}`].join("\n");
  if (!cli.booleans.has("tern")) {
    io.log(fallback);
    return 0;
  }
  const { print, ui } = await import("@stencil-hq/tern");
  const table = ui.table({
    cols: [
      { id: "mark", head: "Mark", mono: true },
      { id: "status", head: "Status" },
      { id: "card", head: "Card" },
      { id: "text", head: "Feedback", grow: 1 },
    ],
    rows: page.items.map(({ id, status, target, text }) => ({
      id,
      cells: { mark: id, status, card: target.cardId ?? "Board", text },
    })),
  });
  await print(ui.card({ head: "Draugh marks", meta: `nextSeq ${page.nextSeq}` }, table), {
    app: "draugh",
    input: io.stdin,
    output: io.stdout,
    env: io.env,
    fallback,
  });
  return 0;
};

const marks = async (ctx: BoardCtx): Promise<number> =>
  printMarks(ctx, await ctx.client.listMarks({ status: ctx.cli.booleans.has("open") ? "open" : "all" }));

const DEFAULT_WAIT_SECONDS = 30;

const wait = async (ctx: BoardCtx): Promise<number> =>
  printMarks(ctx, await ctx.client.waitForFeedback(numFlag(ctx.cli, "timeout") ?? DEFAULT_WAIT_SECONDS));

const ack = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const [rawId = "", ...words] = cli.pos;
  const id = parseMarkId(rawId);
  if (id === null) throw usageError(`Not a valid mark id: ${rawId || "(missing)"}`);
  const commitSha = cli.values.get("commit");
  const body = words.join(" ");
  const req = Schema.decodeUnknownSync(AckMarkRequest)({
    status: cli.values.get("status") ?? (commitSha === undefined ? "seen" : "addressed"),
    ...optionalField("commitSha", commitSha),
    ...optionalField("body", body === "" ? undefined : body),
  });
  const res = await client.ackMark(id, req);
  if (res === null) throw new NotFoundError({ message: `Mark ${id} not found. Run draugh marks to list mark ids.` });
  return printJson(io, res);
};

export const MARK_COMMANDS: CliCommands = [
  ["marks", withBoard(marks)],
  ["ack", withBoard(ack)],
  ["wait", withBoard(wait)],
];
