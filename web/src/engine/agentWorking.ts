import type { Card, Mark } from "../types";

/** How long a card glows after an agent writes it over SSE. */
export const AGENT_WRITE_GLOW_MS = 1500;

/**
 * Cards an agent is busy with right now: an open mark on the card acked "working", an X post still
 * hydrating, or an agent write in the last {@link AGENT_WRITE_GLOW_MS}.
 */
export function agentWorkingIds(cards: readonly Card[], marks: readonly Mark[], recentWrites: ReadonlySet<string>): ReadonlySet<string> {
  const working = new Set(marks.flatMap((m) => (m.status === "working" && m.cardId !== null ? [m.cardId] : [])));
  return new Set(cards.filter((c) => working.has(c.id) || c.x?.pending === true || recentWrites.has(c.id)).map((c) => c.id));
}
