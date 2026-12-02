import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { cardNeighborhood, type OrderedCard } from "../engine/cardOrder";
import { Icon, IconButton } from "./icons";

interface CardPickerMenuProps {
  readonly ordered: readonly OrderedCard[];
  readonly activeId: string | null;
  readonly openMarks?: ReadonlyMap<string, number>;
  readonly onSelect: (cardId: string) => void;
  readonly onClose: () => void;
}

/** Tree-indented card switcher popover with instant parent/children jumps and ordered reading list. */
export const CardPickerMenu = memo(function CardPickerMenu({ ordered, activeId, openMarks, onSelect, onClose }: CardPickerMenuProps): ReactElement {
  const nav = cardNeighborhood(ordered, activeId);
  const hasLinks = nav.parent !== null || nav.children.length > 0;
  const pick = (id: string): void => {
    onSelect(id);
    onClose();
  };

  return (
    <div className="card-picker" role="menu" aria-label="Switch card" onPointerDown={(e) => e.stopPropagation()}>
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

interface CardNavigatorProps {
  readonly ordered: readonly OrderedCard[];
  readonly activeId: string | null;
  readonly openMarks?: ReadonlyMap<string, number>;
  readonly onFocusCard: (cardId: string) => void;
  readonly onOpenDive: (cardId: string) => void;
}

/** Top-center canvas card switcher: step Prev/Next in tree order, jump via dropdown, or pop straight into Deep Dive. */
export const CardNavigator = memo(function CardNavigator({ ordered, activeId, openMarks, onFocusCard, onOpenDive }: CardNavigatorProps): ReactElement | null {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent): void => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (ordered.length < 2) return null;
  const nav = cardNeighborhood(ordered, activeId);
  const label = nav.current ? nav.current.card.title : `${nav.total} cards`;
  const count = nav.current ? `${nav.index + 1}/${nav.total}` : `—/${nav.total}`;
  const targetForDive = nav.current?.card.id ?? ordered[0]?.card.id ?? null;

  return (
    <div ref={rootRef} className="card-nav" data-card-nav="" onPointerDown={(e) => e.stopPropagation()}>
      <IconButton
        icon="prev"
        label="Previous card ([)"
        disabled={!nav.prev}
        onClick={() => nav.prev && onFocusCard(nav.prev.card.id)}
      />
      <button
        type="button"
        className="card-nav__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Jump to any card"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="card-nav__title">{label}</span>
        <span className="card-nav__count">{count}</span>
        <Icon name="tuck" size={14} />
      </button>
      <IconButton
        icon="next"
        label="Next card (])"
        disabled={!nav.next}
        onClick={() => nav.next && onFocusCard(nav.next.card.id)}
      />
      {targetForDive && (
        <>
          <span className="dock-rule" aria-hidden="true" />
          <IconButton icon="expand" label="Open in Deep Dive (Enter)" onClick={() => onOpenDive(targetForDive)} />
        </>
      )}
      {open && <CardPickerMenu ordered={ordered} activeId={activeId} openMarks={openMarks} onSelect={onFocusCard} onClose={() => setOpen(false)} />}
    </div>
  );
});
