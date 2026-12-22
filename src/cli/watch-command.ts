import { followReviews } from "../adapters/mcp/channel.ts";
import type { DeskEvent } from "../domain/api.ts";
import { channelNotice, isChannelEvent, type ChannelNotice } from "../domain/channel-notice.ts";
import type { BoardClient } from "../ports/client.ts";
import { type ParsedCli, numFlag } from "./cli-args.ts";
import { type BoardCtx, type LocalCtx, cliSetting, remoteUrl } from "./cli-context.ts";
import { boardTarget, withBoard } from "./board-target.ts";

// why: a background monitor turns every printed line into a notification.
const reviewLine = (notice: ChannelNotice): string => notice.content.replaceAll("\n", " ");

const compactLine = async (client: BoardClient, event: DeskEvent): Promise<string | null> => {
  if (event.markId === null) return null;
  const view = await client.snapshot();
  const mark = view.openMarks.find((open) => open.id === event.markId);
  if (mark === undefined) return `#${event.markId} ${event.type} by ${event.instance}`;
  const title = view.cards.find((card) => card.id === mark.target.cardId)?.title ?? "-";
  return `#${mark.id} ${event.type} ${JSON.stringify(title)} ${mark.author}: ${mark.text.replace(/\s+/g, " ")}`;
};

const formatWatchLine = (
  cli: ParsedCli,
  client: BoardClient,
  event: DeskEvent,
  board: string,
): Promise<string | null> => {
  if (cli.booleans.has("marks")) {
    const marks = (event.marks ?? []).map((mark) => ({ id: mark.id, cardId: mark.cardId, cardTitle: null, mark }));
    return Promise.resolve(isChannelEvent(event) ? reviewLine(channelNotice({ event, boardId: board, marks })) : null);
  }
  if (cli.booleans.has("compact")) return compactLine(client, event);
  return Promise.resolve(JSON.stringify(event));
};

const watch = async (ctx: BoardCtx): Promise<number> => {
  const { cli, io, client } = ctx;
  const board = ctx.boardId;
  const since = numFlag(cli, "since") ?? 0;
  for await (const event of client.events(since, io.signal)) {
    const line = await formatWatchLine(cli, client, event, board);
    if (line !== null) io.log(line);
    if (io.signal.aborted) break;
  }
  return 0;
};

const watchReviews = async (ctx: LocalCtx, url: string): Promise<number> => {
  const target = boardTarget(ctx, url);
  await target.prepare?.();
  await followReviews(
    {
      baseUrl: url.replace(/\/+$/, ""),
      token: cliSetting(ctx, "token", "DRAUGH_TOKEN"),
      boardId: target.pin,
      since: numFlag(ctx.cli, "since") ?? null,
      fetchImpl: ctx.io.fetchImpl,
      signal: ctx.io.signal,
    },
    (notice) => ctx.io.log(reviewLine(notice)),
  );
  return 0;
};

export const watchCommand = (ctx: LocalCtx): Promise<number> => {
  const url = remoteUrl(ctx);
  return url !== null && ctx.cli.booleans.has("marks") ? watchReviews(ctx, url) : withBoard(watch)(ctx);
};
