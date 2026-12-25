import type { Palette } from "../../../../src/domain/board-values";
import { apiBase } from "../../host";
import type { Card } from "../../types";
import { isObj } from "../loose";
import { boardPath } from "./cardUrls";

export async function fetchCardPdf(boardId: string, palette: Palette, cards: readonly Card[], signal: AbortSignal): Promise<Blob> {
  const response = await fetch(apiBase() + boardPath("/v1/cards/pdf", boardId), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ palette, cards: cards.map(({ id, rev, baseVersion }) => ({ id, rev, baseVersion })) }),
    signal,
  });
  if (response.ok && response.headers.get("content-type") === "application/pdf") return response.blob();
  if ([401, 403].includes(response.status)) throw new Error("Sign in with Board access to export these Cards.");
  const body: unknown = await response.json().catch(() => null);
  if (isObj(body) && isObj(body.error) && typeof body.error.message === "string") {
    if (body.error.message.startsWith("route not found")) throw new Error("This server doesn’t support PDF export.");
    throw new Error(body.error.message);
  }
  throw new Error("PDF export failed. Check your connection and try again.");
}
