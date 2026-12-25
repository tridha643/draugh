import { memo, useRef, useState, type ReactElement } from "react";
import { FILE_PINS, GENERATE_PINS, INSERT_PINS, SHAPE_PINS, TOOL_PINS, type PinId, type PinSpec } from "../engine/dockPins";
import { GROUPED_TOOLS } from "../engine/toolGroups";
import type { OverflowMenuProps } from "./OverflowMenu";
import { Icon } from "../primitives/icons";
import { MoreShapes } from "./MoreShapes";
import { useOriginToward } from "./motion";
import { useMenuDismiss } from "./useMenuDismiss";
import { useRovingMenu } from "./useRovingMenu";

// why: the thumb rests at the bottom of the screen, so the tools people change most go last.
const SECTIONS: readonly { readonly title: string; readonly hint?: string; readonly pins: readonly PinSpec[] }[] = [
  { title: "Canvas", pins: FILE_PINS },
  { title: "Generate", pins: GENERATE_PINS },
  { title: "Insert", pins: INSERT_PINS },
  { title: "More shapes", pins: SHAPE_PINS },
  { title: "Tools", hint: "Hold a marked button and slide to switch", pins: TOOL_PINS },
];

interface TrayCellProps {
  readonly spec: PinSpec;
  readonly active: boolean;
  readonly onPick: (spec: PinSpec) => void;
}

function TrayCell({ spec, active, onPick }: TrayCellProps): ReactElement {
  return (
    <button type="button" role={spec.tool ? "menuitemradio" : "menuitem"} aria-checked={spec.tool ? active : undefined} className="tray-cell" data-action={spec.id} data-active={active || undefined} onClick={() => onPick(spec)}>
      <Icon name={spec.icon} />
      <span className="tray-cell__label">{spec.label}</span>
    </button>
  );
}

interface PinCellProps {
  readonly spec: PinSpec;
  readonly pinned: boolean;
  readonly disabled: boolean;
  readonly onToggle: (id: PinId) => void;
}

function PinCell({ spec, pinned, disabled, onToggle }: PinCellProps): ReactElement {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={pinned} className="tray-cell" data-pin-tool={spec.id} data-active={pinned || undefined} disabled={disabled} onClick={() => onToggle(spec.id)}>
      <Icon name={spec.icon} />
      <span className="tray-cell__label">{spec.label}</span>
      {pinned && (
        <span className="tray-cell__pin">
          <Icon name="pin" size={12} filled />
        </span>
      )}
    </button>
  );
}

export const ToolTray = memo(function ToolTray({ tool, pins, canPin, customized, locked, onPick, onTogglePin, onToggleLock, onReset, onClose }: OverflowMenuProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const onMenuKey = useRovingMenu(ref, '[role="menuitemradio"][aria-checked="true"]');
  useOriginToward(ref, "[data-overflow-toggle]", false);
  useMenuDismiss(ref, onClose);

  const pick = (spec: PinSpec): void => {
    onClose();
    onPick(spec);
  };
  const cell = (spec: PinSpec): ReactElement => {
    if (!editing) return <TrayCell key={spec.id} spec={spec} active={spec.tool === tool} onPick={pick} />;
    const pinned = pins.includes(spec.id) || GROUPED_TOOLS.has(spec.id);
    return <PinCell key={spec.id} spec={spec} pinned={pinned} disabled={GROUPED_TOOLS.has(spec.id) || (!pinned && !canPin)} onToggle={onTogglePin} />;
  };

  const sections = editing ? SECTIONS.filter(({ pins: specs }) => specs !== SHAPE_PINS) : SECTIONS;

  return (
    <div ref={ref} className="overflow-menu tool-tray" role="menu" aria-label="All tools" onPointerDown={(e) => e.stopPropagation()} onKeyDown={onMenuKey}>
      {sections.map(({ title, hint, pins: specs }) => (
        <div key={title} className="tray-group" role="group" aria-label={title}>
          <div className="tray-title" role="presentation">
            {title}
            {hint && <span className="tray-hint">{editing ? "Tap to pin" : hint}</span>}
          </div>
          {specs === SHAPE_PINS ? <MoreShapes tool={tool} onPick={pick} /> : <div className="tray-grid">{specs.map(cell)}</div>}
        </div>
      ))}
      <div className="overflow-foot">
        <button type="button" role="menuitemcheckbox" aria-checked={locked} className="overflow-foot__btn" data-lock-toggle="" data-active={locked || undefined} onClick={onToggleLock}>
          <Icon name="lock" size={14} />
          <span>Keep tool active</span>
        </button>
        {editing && customized && (
          <button type="button" role="menuitem" className="overflow-foot__btn" data-reset-toolbar="" onClick={onReset}>
            Reset
          </button>
        )}
        <button type="button" role="menuitem" className="overflow-foot__btn" data-edit-toolbar="" onClick={() => setEditing((on) => !on)}>
          {editing ? "Done" : "Edit toolbar"}
        </button>
      </div>
    </div>
  );
});
