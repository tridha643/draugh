import { lazy, Suspense, type ReactElement } from "react";
import { mainRevOf } from "../engine/cardOrder";
import type { useBoardState } from "../hooks/useBoardState";
import type { InspectorController } from "../hooks/useInspector";

const InspectorPanel = lazy(() => import("./InspectorPanel").then((mod) => ({ default: mod.InspectorPanel })));

interface BoardInspectorProps {
  readonly state: ReturnType<typeof useBoardState>;
  readonly inspector: InspectorController;
  readonly measuring: boolean;
  readonly diveId: string | null;
  readonly onNotify: (text: string) => void;
}

export function BoardInspector({ state, inspector, measuring, diveId, onNotify }: BoardInspectorProps): ReactElement | null {
  const { inspection } = inspector;
  const card = state.board.cards.find(({ id }) => id === inspection?.cardId);
  if (!inspection || !card || diveId !== null) return null;
  return (
    <Suspense fallback={null}>
      <InspectorPanel
        inspection={inspection}
        card={card}
        mainRev={mainRevOf(state.board.cards, card)}
        board={state.client.board}
        palette={state.palette}
        readonly={state.readonly}
        measuring={measuring}
        inspector={inspector}
        onNotify={onNotify}
      />
    </Suspense>
  );
}
