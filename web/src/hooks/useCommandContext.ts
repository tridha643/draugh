import { useMemo } from "react";
import { PALETTE_LABELS } from "../components/CollapsibleDock";
import { primitiveFrames } from "../engine/agentCanvas";
import { orderBoardStops } from "../engine/boardNavigation";
import type { CommandAction, CommandContext } from "../engine/commands";
import type { OverlayModal } from "./boardPanels";
import { NO_PRIMITIVES } from "./emptyCollections";
import { MOD_KEY } from "./shortcutLabels";
import { PALETTES } from "../../../src/domain/board-values";
import type { UseBoardChromeOptions } from "./boardChromeOptions";

export function useCommandContext(
  options: UseBoardChromeOptions,
  overlay: OverlayModal | null,
  runCommand: (action: CommandAction) => void,
): CommandContext | null {
  const { boardId, state, selection, orderedCards, nav } = options;

  return useMemo<CommandContext | null>(() => {
    if (overlay !== "palette") return null;
    const allFrames = [
      ...state.board.frames,
      ...primitiveFrames(state.board.primitives ?? NO_PRIMITIVES),
    ];
    const layerFrames = orderBoardStops(state.board.cards, state.board.edges, allFrames)
      .filter((stop) => stop.kind === "frame")
      .map((stop) => ({ id: stop.id, name: stop.title }));
    return {
      readonly: state.readonly,
      mod: MOD_KEY,
      activeCardId: selection.engaged ?? (selection.selection.size === 1 ? [...selection.selection][0] ?? null : null),
      cards: orderedCards.map(({ card: { id, title, kind }, parentId }) => ({ id, title, kind, parentId })),
      frames: layerFrames,
      boards: nav?.boards ?? null,
      boardId,
      palettes: PALETTES.map((id) => ({ id, label: PALETTE_LABELS[id] })),
      palette: state.palette,
      run: runCommand,
    };
  }, [
    boardId,
    nav,
    orderedCards,
    overlay,
    runCommand,
    selection.engaged,
    selection.selection,
    state.board.cards,
    state.board.edges,
    state.board.frames,
    state.board.primitives,
    state.palette,
    state.readonly,
  ]);
}
