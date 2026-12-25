import { frameIndex } from "../engine/structure";
import { memo, useId, useMemo, type ReactElement } from "react";
import { isSafari, isTouchScreen } from "../engine/device";
import { primitiveToInk } from "../engine/agentCanvas";
import { leaderPath } from "../engine/noteLeader";
import { noteSizeOf } from "../engine/notePlacement";
import { noteTargetBounds, type TargetLookup } from "../engine/noteTargetBounds";
import type { Bounds } from "../../../src/domain/geo";
import type { AgentPrimitive, CanvasFrame, Frame, InkShape, Mark } from "../types";
import { InkShapeView } from "./InkShapeView";

// why: under `overflow: visible` Chrome re-layerizes every shape on each pan frame (about 50 ms for 2000 shapes).
const WORLD_HALF_PX = 1_000_000;
const WORLD_SVG = {
  viewBox: `${-WORLD_HALF_PX} ${-WORLD_HALF_PX} ${2 * WORLD_HALF_PX} ${2 * WORLD_HALF_PX}`,
  style: { left: -WORLD_HALF_PX, top: -WORLD_HALF_PX, width: 2 * WORLD_HALF_PX, height: 2 * WORLD_HALF_PX, overflow: "hidden" },
} as const;

// why: Safari allocates tiles for both world-sized SVGs as the Board pans, even when there's no ink, until the tab crashes.
const inkViewport = () => isSafari() || isTouchScreen() ? undefined : WORLD_SVG;

interface InkLayerProps {
  readonly frames?: readonly CanvasFrame[];
  readonly ink: readonly InkShape[];
  readonly marks: readonly Mark[];
  readonly targets: TargetLookup;
  readonly cardFrames?: ReadonlyMap<string, Frame>;
  readonly clippedIds?: ReadonlySet<string>;
}

const cardClipId = (cardId: string): string => `ink-clip-${cardId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

export const InkLayer = memo(function InkLayer({ ink, marks, targets, cardFrames, clippedIds, frames }: InkLayerProps): ReactElement {
  const prefix = useId();
  const masks = useMemo(() => {
    const masks = new Map<string, { id: string; box: Bounds }>();
    if (frames?.length) {
      const index = frameIndex(frames);
      for (const shape of ink) {
        if (!shape.parentId || masks.has(shape.parentId)) continue;
        const box = index.get(shape.parentId)?.clip;
        if (box) masks.set(shape.parentId, { id: `${prefix}-frame-${masks.size}`, box });
      }
    }
    return masks;
  }, [frames, ink, prefix]);
  const renderShape = (shape: InkShape) => {
    const mask = shape.parentId && masks.get(shape.parentId);
    const view = <InkShapeView key={shape.id} shape={shape} />;
    return mask ? <g key={shape.id} clipPath={`url(#${mask.id})`}>{view}</g> : view;
  };

  const hidden = useMemo(() => {
    const set = new Set<string>();
    for (const m of marks) {
      if (m.status === "resolved") set.add(m.id);
    }
    return set;
  }, [marks]);

  const { free, byCard } = useMemo(() => {
    const freeList: InkShape[] = [];
    const grouped = new Map<string, InkShape[]>();
    const clipCard = (s: InkShape) => {
      const shouldClip = clippedIds ? clippedIds.has(s.id) : Boolean(s.sectionAnchor);
      return s.cardId && shouldClip && cardFrames?.has(s.cardId) ? s.cardId : null;
    };
    for (const s of ink) {
      if (s.markId && hidden.has(s.markId)) continue;
      const cardId = clipCard(s);
      if (!cardId) {
        freeList.push(s);
        continue;
      }
      const list = grouped.get(cardId);
      if (list) list.push(s);
      else grouped.set(cardId, [s]);
    }
    return { free: freeList, byCard: grouped };
  }, [ink, hidden, cardFrames, clippedIds]);

  return (
    <svg className="layer layer--ink" aria-hidden="true" {...inkViewport()}>
      {masks.size > 0 && (
        <defs>
          {[...masks].map(([frameId, { id, box }]) => (
            <clipPath key={frameId} id={id}>
              <rect data-frame-clip={frameId} x={box.x} y={box.y} width={box.w} height={box.h} />
            </clipPath>
          ))}
        </defs>
      )}
      {byCard.size > 0 && cardFrames && (
        <defs>
          {[...byCard.keys()].map((cardId) => {
            const f = cardFrames.get(cardId);
            if (!f) return null;
            return (
              <clipPath key={cardId} id={cardClipId(cardId)}>
                <rect x={f.x} y={f.y} width={f.w} height={f.h} rx={3} />
              </clipPath>
            );
          })}
        </defs>
      )}
      {marks.map((m) => {
        const box = m.note && m.status !== "resolved" ? noteTargetBounds(m, targets) : null;
        if (!box || !m.note) return null;
        return <path key={`lead-${m.clientKey ?? m.id}`} data-leader-mark={m.id} data-author-kind={m.authorKind} className="note-leader" d={leaderPath(box, { ...m.note, ...noteSizeOf(m) })} />;
      })}
      {[...byCard.entries()].map(([cardId, shapes]) => (
        <g key={`card-ink-${cardId}`} data-card-ink-group={cardId}>
          <g clipPath={`url(#${cardClipId(cardId)})`}>
            {shapes.map(renderShape)}
          </g>
        </g>
      ))}
      {free.map(renderShape)}
    </svg>
  );
});

export const AgentInkLayer = memo(function AgentInkLayer({ primitives }: { readonly primitives: readonly AgentPrimitive[] }): ReactElement {
  const shapes = useMemo(() => primitives.flatMap((p) => primitiveToInk(p) ?? []), [primitives]);
  return (
    <svg className="layer layer--ink layer--agent" aria-hidden="true" {...inkViewport()}>
      {shapes.map((s) => (
        <InkShapeView key={s.id} shape={s} />
      ))}
    </svg>
  );
});
