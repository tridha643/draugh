import { useCallback } from "react";
import { GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { filterCardIds } from "../engine/cardOrder";
import type { Popover } from "./boardPanels";
import type { UseBoardChromeOptions } from "./boardChromeOptions";

export interface SearchActions {
  readonly onSearchChange: (query: string) => void;
  readonly onSearchSubmit: () => void;
  readonly onSearchClose: () => void;
}

export function useSearchActions(
  options: UseBoardChromeOptions,
  searchQuery: string,
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>,
  setPopover: React.Dispatch<React.SetStateAction<Popover | null>>,
): SearchActions {
  const { stateRef, camera, orderedCards, focusCard } = options;

  const onSearchChange = useCallback(
    (nextQuery: string) => {
      setSearchQuery(nextQuery);
      const cards = stateRef.current.present().cards;
      const hits = filterCardIds(cards, nextQuery);
      if (!hits || hits.size === 0) return;
      const bounds = unionBoundsOrNull(cards.filter((card) => hits.has(card.id)).map((card) => card.frame));
      if (bounds) camera.glideToBounds(bounds, 72, GLIDE_OMEGA_AUTO);
    },
    [camera, setSearchQuery, stateRef],
  );

  const onSearchSubmit = useCallback(() => {
    const hits = filterCardIds(stateRef.current.present().cards, searchQuery);
    if (hits?.size === 0) return;
    const firstCard = hits
      ? orderedCards.find((entry) => hits.has(entry.card.id))?.card
      : orderedCards[0]?.card;
    setPopover(null);
    setSearchQuery("");
    if (firstCard) focusCard(firstCard.id);
  }, [focusCard, orderedCards, searchQuery, setPopover, setSearchQuery, stateRef]);

  const onSearchClose = useCallback(() => {
    setPopover((current) => (current === "search" ? null : current));
    setSearchQuery("");
  }, [setPopover, setSearchQuery]);

  return { onSearchChange, onSearchSubmit, onSearchClose };
}
