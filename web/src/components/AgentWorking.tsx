import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import type { AgentCardState } from "../engine/agentWorking";
import type { Card } from "../types";

interface AgentWorkingCardProps {
  readonly card: Card;
  readonly mode: AgentCardState;
  readonly rank: number;
}

function AgentWorkingCard({ card, mode, rank }: AgentWorkingCardProps): ReactElement {
  const { x, y, w, h } = card.frame;
  const cardRef = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(true);

  // why: browsers keep running animations on a visible page, even when the Card is outside the view.
  useEffect(() => {
    const element = cardRef.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)?.isIntersecting ?? true));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={cardRef}
      className="agent-working"
      data-agent-working={card.id}
      data-agent-state={mode}
      data-offscreen={!onScreen || undefined}
      style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: h, zIndex: rank }}
    >
      <div className={mode === "working" ? "agent-working__dither" : "agent-working__arrival"} aria-hidden="true" />
      <span className="agent-working__pill">
        <span className="agent-working__dot" aria-hidden="true" />
        {mode === "working" ? "Working" : "Updated"}
      </span>
    </div>
  );
}

interface AgentWorkingLayerProps {
  readonly cards: readonly Card[];
  readonly states: ReadonlyMap<string, AgentCardState>;
  readonly ranks: ReadonlyMap<string, number>;
}

export const AgentWorkingLayer = memo(function AgentWorkingLayer({ cards, states, ranks }: AgentWorkingLayerProps): ReactElement {
  return (
    <>
      {cards
        .filter((card) => states.has(card.id))
        .map((card) => (
          <AgentWorkingCard key={card.id} card={card} mode={states.get(card.id) ?? "working"} rank={ranks.get(card.id) ?? 0} />
        ))}
    </>
  );
});
