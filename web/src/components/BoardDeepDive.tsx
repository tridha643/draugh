import { lazy, Suspense, useMemo, type ReactElement } from "react";
import type { BoardHudProps } from "./boardHudProps";

const DeepDiveModal = lazy(() =>
  import("./DeepDiveModal").then((mod) => ({ default: mod.DeepDiveModal })),
);

type BoardDeepDiveProps = Pick<
  BoardHudProps,
  "state" | "anchors" | "notes" | "diveId" | "orderedCards" | "onNavigateDive" | "onCloseDive" | "onNotify" | "onReverted"
>;

export function BoardDeepDive({
  state,
  anchors,
  notes,
  diveId,
  orderedCards,
  onNavigateDive,
  onCloseDive,
  onNotify,
  onReverted,
}: BoardDeepDiveProps): ReactElement | null {
  const { board, client, palette } = state;
  const openMarksByCard = useMemo(() => {
    const counts = new Map<string, number>();
    for (const mark of board.marks) {
      if (mark.status !== "open" || !mark.cardId) continue;
      counts.set(mark.cardId, (counts.get(mark.cardId) ?? 0) + 1);
    }
    return counts;
  }, [board.marks]);
  const diveCard = useMemo(
    () => (diveId ? board.cards.find((card) => card.id === diveId) : undefined),
    [board.cards, diveId],
  );
  if (!diveCard) return null;
  return (
    <Suspense fallback={null}>
      <DeepDiveModal
        card={diveCard}
        ordered={orderedCards}
        openMarks={openMarksByCard}
        anchoredInk={board.ink}
        anchorLayout={anchors.anchorLayouts.get(diveCard.id)}
        palette={palette}
        client={client}
        onNavigate={onNavigateDive}
        onClose={onCloseDive}
        onStroke={anchors.onDiveStroke}
        onStrokeAnchor={anchors.onDiveStrokeAnchor}
        onUndoStroke={anchors.onDiveUndoStroke}
        onMark={anchors.onDiveMark}
        onPrompt={notes.onCardPrompt}
        onNotify={onNotify}
        onReverted={onReverted}
      />
    </Suspense>
  );
}
