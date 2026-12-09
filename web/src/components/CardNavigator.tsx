import { memo, useRef, type ReactElement } from "react";
import { cardNeighborhood, type OrderedCard } from "../engine/cardOrder";
import { useRovingMenu } from "./useRovingMenu";

interface CardPickerMenuProps {
  readonly ordered: readonly OrderedCard[];
  readonly activeId: string | null;
  readonly openMarks?: ReadonlyMap<string, number>;
  readonly onSelect: (cardId: string) => void;
  readonly onClose: () => void;
}

/** Tree-indented card switcher popover inside Deep Dive with parent/children jumps and ordered reading list. */
export const CardPickerMenu = memo(function CardPickerMenu({ ordered, activeId, openMarks, onSelect, onClose }: CardPickerMenuProps): ReactElement {
  const nav = cardNeighborhood(ordered, activeId);
  const hasLinks = nav.parent !== null || nav.children.length > 0;
  const pick = (id: string): void => {
    onSelect(id);
    onClose();
  };
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = useRovingMenu(ref, ".card-picker__item[data-active]");

  return (
    <div ref={ref} className="card-picker" role="menu" aria-label="Switch card" onPointerDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      {hasLinks && (
        <div className="card-picker__links">
          {nav.parent && (
            <button type="button" className="card-picker__chip" role="menuitem" onClick={() => pick(nav.parent!.card.id)}>
              <span className="card-picker__dir" aria-hidden="true">
                ↑
              </span>
              <span className="card-picker__label">{nav.parent.card.title}</span>
            </button>
          )}
          {nav.children.map((child) => (
            <button key={child.card.id} type="button" className="card-picker__chip" role="menuitem" onClick={() => pick(child.card.id)}>
              <span className="card-picker__dir" aria-hidden="true">
                ↓
              </span>
              <span className="card-picker__label">{child.card.title}</span>
            </button>
          ))}
        </div>
      )}
      <div className="card-picker__list">
        {ordered.map((item) => {
          const active = item.card.id === activeId;
          const indent = Math.min(item.depth, 5) * 14;
          const marks = openMarks?.get(item.card.id) ?? 0;
          return (
            <button
              key={item.card.id}
              type="button"
              role="menuitem"
              className="card-picker__item"
              data-active={active || undefined}
              style={indent > 0 ? { paddingLeft: 10 + indent } : undefined}
              onClick={() => pick(item.card.id)}
            >
              <span className="card-picker__idx">{String(item.index + 1).padStart(2, "0")}</span>
              {item.depth > 0 && (
                <span className="card-picker__branch" aria-hidden="true">
                  ↳
                </span>
              )}
              <span className="card-picker__title">{item.card.title}</span>
              {marks > 0 && (
                <span className="card-picker__marks" title={`${marks} open comment${marks === 1 ? "" : "s"}`}>
                  {marks}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});
