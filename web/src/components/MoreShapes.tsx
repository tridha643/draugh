import type { KeyboardEvent, ReactElement } from "react";
import { SHAPE_PINS, type PinSpec } from "../engine/dockPins";
import { Icon } from "../primitives/icons";
import type { Tool } from "../types";

function moveInGrid(event: KeyboardEvent<HTMLElement>): void {
  const cells = [...event.currentTarget.querySelectorAll("button")];
  const columns = cells.filter((cell) => cell.offsetTop === cells[0]?.offsetTop).length;
  const steps: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
  const step = steps[event.key];
  if (step === undefined) return;
  const next = cells[cells.findIndex((cell) => cell === document.activeElement) + step];
  // why: from the first or last row, the menu's own arrow handler carries focus to the item outside the grid.
  if (!next && Math.abs(step) === columns) return cells.at(step < 0 ? 0 : -1)?.focus();
  event.preventDefault();
  event.stopPropagation();
  next?.focus();
}

export function MoreShapes({ tool, onPick }: { readonly tool: Tool; readonly onPick: (spec: PinSpec) => void }): ReactElement {
  return (
    <div className="more-shapes" onKeyDown={moveInGrid}>
      {SHAPE_PINS.map((spec) => (
        <button key={spec.id} type="button" role="menuitemradio" aria-checked={spec.tool === tool} aria-label={spec.label} title={spec.label} className="more-shapes__cell" data-action={spec.id} data-active={spec.tool === tool || undefined} onClick={() => onPick(spec)}>
          <Icon name={spec.icon} />
        </button>
      ))}
    </div>
  );
}
