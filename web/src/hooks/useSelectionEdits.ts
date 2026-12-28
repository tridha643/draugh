import { editableInk } from "../engine/structure";
import { useCallback } from "react";
import { edgeLookFromPrefs, type ArrowPrefs } from "../engine/arrowPrefs";
import type { AlignMode, DistributeAxis } from "../engine/alignSelection";
import { nudgeSelection } from "../engine/translateSelection";
import { reorderInkShapes, type ReorderDirection } from "../engine/reorderInkShapes";
import { isLineShape } from "../engine/rigShapes";
import { restyleShape, type RigStylePatch } from "../engine/inkStyle";
import { setLineRouting } from "../engine/lineRouting";
import type { ArrowStyle, Board, Edge } from "../types";
import type { LineRouting } from "../../../src/domain/board-values";
import { withRig } from "./carriedItems";
import { patchEdge } from "./edgePatch";
import type { BoardStateHandle } from "./boardStateHandle";
import type { SelectionPicks } from "./selectionSnapshot";

// why: the selection toolbar that calls these loads the same module, so it is already here by the first click.
const loadAlignment = () => import("../engine/alignSelection");

export interface SelectionEdits {
  readonly onStyle: (patch: RigStylePatch) => void;
  readonly onAlign: (mode: AlignMode) => Promise<void>;
  readonly onDistribute: (axis: DistributeAxis) => Promise<void>;
  readonly onReorder: (direction: ReorderDirection) => void;
  readonly onRouting: (routing: LineRouting) => void;
  readonly onArrowStyle: (strokeStyle: ArrowStyle) => void;
  readonly commitEdge: (next: Board, edgeId: string) => void;
  readonly onEdgeLook: (patch: Partial<Pick<Edge, "style" | "routing" | "color">>) => void;
  readonly nudge: (dx: number, dy: number) => void;
}

export function useSelectionEdits(
  stateRef: React.RefObject<BoardStateHandle>,
  selectionRef: React.RefObject<SelectionPicks>,
  rememberArrow: (patch: ArrowPrefs) => void,
): SelectionEdits {
  const commitRig = useCallback(
    (
      transform: (
        board: Board,
        cardIds: ReadonlySet<string>,
        inkIds: ReadonlySet<string>,
      ) => Board,
    ) => {
      const { selection: cardIds, inkSelection: inkIds } = selectionRef.current;
      const boardState = stateRef.current;
      const present = boardState.present();
      const editable = editableInk(present, inkIds);
      if (!editable.size && !cardIds.size) return;
      const next = transform(present, cardIds, editable);
      if (next !== present) boardState.commitBoard(next);
    },
    [stateRef],
  );

  const onStyle = useCallback(
    (patch: RigStylePatch) =>
      commitRig((board, _cardIds, inkIds) => ({
        ...board,
        ink: board.ink.map((shape) => (inkIds.has(shape.id) ? restyleShape(shape, patch) : shape)),
      })),
    [commitRig],
  );

  const onAlign = useCallback(
    async (mode: AlignMode) => {
      const { alignSelection } = await loadAlignment();
      commitRig((board, cardIds, inkIds) =>
        withRig(board, alignSelection(board.cards, board.ink, cardIds, inkIds, mode)),
      );
    },
    [commitRig],
  );

  const onDistribute = useCallback(
    async (axis: DistributeAxis) => {
      const { distributeSelection } = await loadAlignment();
      commitRig((board, cardIds, inkIds) =>
        withRig(board, distributeSelection(board.cards, board.ink, cardIds, inkIds, axis)),
      );
    },
    [commitRig],
  );

  const onReorder = useCallback(
    (direction: ReorderDirection) =>
      commitRig((board, _cardIds, inkIds) => {
        const ink = reorderInkShapes(board.ink, inkIds, direction);
        return ink === board.ink ? board : { ...board, ink };
      }),
    [commitRig],
  );

  const onRouting = useCallback(
    (routing: LineRouting) => {
      rememberArrow({ routing });
      commitRig((board, _cardIds, inkIds) => ({
        ...board,
        ink: board.ink.map((shape) =>
          inkIds.has(shape.id) && isLineShape(shape) ? setLineRouting(shape, routing) : shape,
        ),
      }));
    },
    [commitRig, rememberArrow],
  );

  const onArrowStyle = useCallback(
    (strokeStyle: ArrowStyle) => {
      const { inkSelection } = selectionRef.current;
      if (stateRef.current.present().ink.some((s) => inkSelection.has(s.id) && isLineShape(s))) rememberArrow({ style: strokeStyle });
      commitRig((board, _cardIds, inkIds) => ({
        ...board,
        ink: board.ink.map((shape) =>
          inkIds.has(shape.id) && "x1" in shape ? { ...shape, strokeStyle } : shape,
        ),
      }));
    },
    [commitRig, rememberArrow, stateRef],
  );

  const commitEdge = useCallback(
    (next: Board, edgeId: string) => {
      const boardState = stateRef.current;
      boardState.commitBoard(next);
      const edge = next.edges.find((candidate) => candidate.id === edgeId);
      if (edge) void boardState.client.patchIncomingEdges(edge.to, next.edges);
    },
    [stateRef],
  );

  const onEdgeLook = useCallback(
    (patch: Partial<Pick<Edge, "style" | "routing" | "color">>) => {
      const edgeId = selectionRef.current.selectedEdge;
      if (!edgeId) return;
      rememberArrow(edgeLookFromPrefs(patch));
      const next = patchEdge(
        stateRef.current.present(),
        edgeId,
        patch.routing ? { ...patch, bend: undefined } : patch,
      );
      if (next) commitEdge(next, edgeId);
    },
    [commitEdge, rememberArrow, stateRef],
  );

  const nudge = useCallback(
    (dx: number, dy: number) =>
      commitRig((board, cardIds, inkIds) =>
        withRig(board, nudgeSelection(board.cards, board.ink, cardIds, inkIds, dx, dy)),
      ),
    [commitRig],
  );

  return {
    onStyle,
    onAlign,
    onDistribute,
    onReorder,
    onRouting,
    onArrowStyle,
    commitEdge,
    onEdgeLook,
    nudge,
  };
}
