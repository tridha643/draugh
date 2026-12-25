import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import type { Bounds } from "../../../src/domain/geo";
import type { AgentCardState } from "../engine/agentWorking";
import type { Reservation } from "../engine/reservations";
import type { CanvasFrame, Card } from "../types";

const LABELS = { working: "Working", updated: "Updated", reserved: null } as const;

interface AgentWorkingBoxProps {
  readonly id: string;
  readonly box: Bounds;
  readonly mode: AgentCardState | "reserved";
  readonly rank: number;
  readonly reservation: Reservation | undefined;
  readonly onRelease: ((reservation: Reservation) => void) | undefined;
}

function pillText(mode: AgentWorkingBoxProps["mode"], reservation: Reservation | undefined): string {
  const { instance, expiresAt, wantedBy, note } = reservation ?? {};
  const end = expiresAt && new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return [LABELS[mode], instance, end && `until ${end}`, wantedBy && `${wantedBy} is next`, note].filter(Boolean).join(" · ");
}

function AgentWorkingBox({ id, box, mode, rank, reservation, onRelease }: AgentWorkingBoxProps): ReactElement {
  const { x, y, w, h } = box;
  const boxRef = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(true);

  // why: browsers keep running animations on a visible page, even when the Card is outside the view.
  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)?.isIntersecting ?? true));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={boxRef}
      className="agent-working"
      data-agent-working={id}
      data-agent-state={mode}
      data-reserved={reservation !== undefined || undefined}
      data-offscreen={!onScreen || undefined}
      style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: h, zIndex: rank }}
    >
      {mode !== "reserved" && (
        <div className={mode === "working" ? "agent-working__dither" : "agent-working__arrival"} aria-hidden="true" />
      )}
      <span className="agent-working__pill">
        <span className="agent-working__dot" aria-hidden="true" />
        <span className="agent-working__text">{pillText(mode, reservation)}</span>
        {reservation && onRelease && (
          <button
            type="button"
            className="agent-working__release"
            aria-label={`Release ${reservation.instance}'s reservation`}
            title="Release"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => onRelease(reservation)}
          >
            ×
          </button>
        )}
      </span>
    </div>
  );
}

interface AgentWorkingLayerProps {
  readonly cards: readonly Card[];
  readonly states: ReadonlyMap<string, AgentCardState>;
  readonly ranks: ReadonlyMap<string, number>;
  readonly frames?: readonly CanvasFrame[];
  readonly reservations?: readonly Reservation[];
  readonly onRelease?: ((reservation: Reservation) => void) | undefined;
}

export const AgentWorkingLayer = memo(function AgentWorkingLayer({
  cards,
  states,
  ranks,
  frames = [],
  reservations = [],
  onRelease,
}: AgentWorkingLayerProps): ReactElement {
  const held = new Map(reservations.map((item) => [`${item.target.kind} ${item.target.id}`, item]));
  const boxes = [
    ...cards.map(({ id, frame }) => ({
      id, box: frame, state: states.get(id), rank: ranks.get(id) ?? 0, reservation: held.get(`card ${id}`),
    })),
    ...frames.map((frame) => ({
      id: frame.id, box: frame, state: undefined, rank: 0, reservation: held.get(`frame ${frame.id}`),
    })),
  ];
  return (
    <>
      {boxes
        .filter(({ state, reservation }) => state ?? reservation)
        .map(({ id, box, state, rank, reservation }) => (
          <AgentWorkingBox
            key={`${reservation?.target.kind ?? "card"} ${id}`}
            id={id}
            box={box}
            mode={state ?? "reserved"}
            rank={rank}
            reservation={reservation}
            onRelease={onRelease}
          />
        ))}
    </>
  );
});
