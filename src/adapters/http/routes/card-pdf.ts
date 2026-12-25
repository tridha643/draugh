import { Schema } from "effect";
import { Palette } from "../../../domain/board.ts";
import { BaseVersion, CardId } from "../../../domain/board-ids.ts";
import { MAX_PDF_CARDS, pdfCardIssue } from "../../../domain/card-pdf.ts";
import { parseInstance } from "../../../domain/card-props.ts";
import { MAX_BODY_BYTES } from "../../../domain/limits.ts";
import type { CardDetailView } from "../../../domain/views.ts";
import { BadRequestError, ConflictError, PayloadTooLargeError, UnavailableError } from "../../../ports/errors.ts";
import { decodeRequestInput, readJsonRecord } from "../request-body.ts";
import type { AuthedCtx } from "../request-context.ts";
import { orNotFound } from "../request-params.ts";
import { sendResponseBody } from "../responses.ts";

const PdfSelection = Schema.Struct({
  palette: Palette,
  cards: Schema.Array(Schema.Struct({ id: CardId, rev: Schema.Int, baseVersion: BaseVersion })).pipe(
    Schema.check(Schema.isBetweenLength(1, MAX_PDF_CARDS)),
  ),
});

const checkBudget = (cards: ReadonlyArray<CardDetailView>) => {
  let pixels = 0;
  let bytes = 0;
  for (const card of cards) {
    const component = card.kind === "html" ? parseInstance(card.content)?.source : undefined;
    const issue = pdfCardIssue({ ...card, component });
    if (issue) throw new BadRequestError({ message: issue, issues: [] });
    pixels += card.frame.w * card.frame.h;
    bytes += card.totalBytes;
  }
  if (pixels > 24_000_000 || bytes > 4 * 1024 * 1024)
    throw new PayloadTooLargeError({
      message: "Select fewer Cards. The PDF limit is 24 megapixels or 4 MiB of source.",
    });
};

const selectedCards = async (ctx: AuthedCtx, selection: typeof PdfSelection.Type) => {
  const ids = selection.cards.map(({ id }) => id);
  if (new Set(ids).size !== ids.length)
    throw new BadRequestError({ message: "Select each Card only once.", issues: [] });
  const { items } = await ctx.handlers.getCards(ids, { raw: true }, ctx.caller);
  const byId = new Map(items.map((card) => [card.id, card]));
  return selection.cards.map(({ id, rev, baseVersion }) => {
    const card = orNotFound(byId.get(id) ?? null, `Card ${id} is no longer available.`);
    if (card.rev !== rev || card.baseVersion !== baseVersion)
      throw new ConflictError({
        message: `Card ${id} changed. Reopen export to use its latest revision.`,
        currentBaseVersion: card.baseVersion,
      });
    return card;
  });
};

let exporting = false;

export const sendCardPdf = async (ctx: AuthedCtx): Promise<void> => {
  const selection = decodeRequestInput(PdfSelection, await readJsonRecord(ctx.req, 4096), "PDF selection");
  const { renderPdf } = ctx.opts;
  if (!renderPdf || exporting)
    throw new UnavailableError({ message: "PDF export is unavailable. Try again shortly.", retryAfterSeconds: 10 });
  exporting = true;
  try {
    const cards = await selectedCards(ctx, selection);
    checkBudget(cards);
    const pdf = await renderPdf(cards, selection.palette);
    if (pdf.byteLength > MAX_BODY_BYTES)
      throw new PayloadTooLargeError({ message: "The PDF exceeds 16 MiB. Select fewer Cards." });
    sendResponseBody(ctx.res, 200, "application/pdf", pdf, {
      "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${ctx.boardId}.pdf"`,
    });
  } finally {
    exporting = false;
  }
};
