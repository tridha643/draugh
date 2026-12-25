import { randomUUID } from "node:crypto";
import type { CardId } from "../../../domain/board-ids.ts";
import { PALETTES } from "../../../domain/board-values.ts";
import { SNAPSHOT_SCALES } from "../../../domain/snapshot-scale.ts";
import { BadRequestError } from "../../../ports/errors.ts";
import { etagMatches, strongEtag } from "../http-cache.ts";
import type { AuthedCtx } from "../request-context.ts";
import { headerValue, orNotFound } from "../request-params.ts";
import { DEFAULT_SECURITY_HEADERS, sendResponseBody } from "../responses.ts";

const oneOf = <T extends string | number>(ctx: AuthedCtx, name: string, allowed: ReadonlyArray<T>): T | undefined => {
  const raw = ctx.url.searchParams().get(name);
  if (raw === null) return undefined;
  const value = allowed.find((option) => String(option) === raw);
  if (value === undefined)
    throw new BadRequestError({ message: `${name} must be one of ${allowed.join(", ")}`, issues: [] });
  return value;
};

// why: a Card that has just grown on screen asks for its new picture before its new size is saved.
const snapshotSize = (ctx: AuthedCtx) => {
  const raw = ctx.url.searchParams().get("size");
  if (raw === null) return undefined;
  const match = /^(\d{1,6})x(\d{1,6})$/.exec(raw);
  if (match === null)
    throw new BadRequestError({ message: "size must be a width and height like 640x480", issues: [] });
  return { w: Number(match[1]), h: Number(match[2]) };
};

const snapshotView = (ctx: AuthedCtx) => ({
  size: snapshotSize(ctx),
  palette: oneOf(ctx, "palette", PALETTES),
  scale: oneOf(ctx, "scale", SNAPSHOT_SCALES),
});

// why: a deploy can change how Cards are drawn, so pictures from an older server must not match.
const PICTURE_RUN = randomUUID();

export const sendCardPng = async (ctx: AuthedCtx, id: CardId): Promise<void> => {
  const view = snapshotView(ctx);
  const missing = `card ${id} has no PNG`;
  const inputs = orNotFound(await ctx.handlers.getCardPngInputs(id, view), missing);
  const headers = { ETag: strongEtag(Buffer.from(PICTURE_RUN + inputs)), "Cache-Control": "private, no-cache" };
  if (etagMatches(headerValue(ctx.req, "if-none-match"), headers.ETag)) {
    ctx.res.writeHead(304, { ...DEFAULT_SECURITY_HEADERS, ...headers });
    ctx.res.end();
    return;
  }
  const png = orNotFound(await ctx.handlers.getCardPng(id, view), missing);
  sendResponseBody(ctx.res, 200, "image/png", png, headers);
};
