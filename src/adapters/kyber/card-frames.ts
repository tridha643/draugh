import type { CardSummary } from "../../domain/board.ts";
import { AUTOFIT_HYSTERESIS_PX, clampAutoHeight } from "../../domain/card-sizing.ts";
import type { BoardStoreShape } from "../../ports/board-store.ts";
import { layoutConflict, placedFrame } from "../../ports/layout.ts";
import type { BadRequestError, ConflictError } from "../../ports/errors.ts";
import { Refusal, isRefusal, type Mutate } from "./history.ts";
import { cardSummary } from "./card-version.ts";
import { readCardRow, upsertCardRow } from "./card-rows.ts";
import { prepareIncomingEdges } from "./incoming-edges.ts";

export const frameWrites = (mutate: Mutate): Pick<BoardStoreShape, "placeCard" | "syncAutoFitHeight"> => ({
  placeCard: (id, patch, author, eventOf) =>
    mutate<CardSummary | null, BadRequestError | ConflictError>(async (m) => {
      const current = await readCardRow(m.tx, m.key, id);
      if (!current) return null;
      const conflict = layoutConflict(patch.layoutGuard, author, m.currentSeq);
      if (conflict) return new Refusal(conflict);
      const applyEdges = await prepareIncomingEdges(m, id, patch.edges);
      if (isRefusal(applyEdges)) return applyEdges;
      const card = { ...current, frame: placedFrame(current.frame, patch), seq: m.seq, author };
      await upsertCardRow(m.tx, m.key, card);
      await m.commit({ upsertCards: [card], ...(await applyEdges()) }, `place ${id}`, author);
      return cardSummary(card);
    }, eventOf),
  syncAutoFitHeight: (id, height, eventOf) =>
    mutate(async ({ seq, tx, key }) => {
      const current = await readCardRow(tx, key, id);
      if (!current) return null;
      const h = height === undefined ? current.frame.h : clampAutoHeight(current.kind, height);
      const changed = current.frame.heightMode === "auto" && Math.abs(h - current.frame.h) >= AUTOFIT_HYSTERESIS_PX;
      const next = changed ? { ...current, frame: { ...current.frame, h }, seq } : current;
      if (changed) {
        await upsertCardRow(tx, key, next);
        await tx`update draugh_boards set seq=${seq},
            uncommitted_cards=array_append(array_remove(uncommitted_cards, ${id}), ${id}) where board=${key}`;
      }
      return { card: cardSummary(next), changed };
    }, eventOf),
});
