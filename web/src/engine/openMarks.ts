import type { Mark } from "../types";

export function openMarksByCard(marks: readonly Mark[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { status, cardId } of marks) {
    if (status !== "resolved" && cardId) counts.set(cardId, (counts.get(cardId) ?? 0) + 1);
  }
  return counts;
}
