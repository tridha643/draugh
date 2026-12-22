import type { ReactElement, RefObject } from "react";
import { createPortal } from "react-dom";
import type { OverflowAction, PinSpec } from "../engine/dockPins";
import { LINE_FLICK, MORE_FLICK, SHAPE_FLICK, type FlickSlot } from "../engine/toolFlick";
import { phoneHint } from "../engine/phoneHint";
import { phoneExtras, phoneRow } from "../engine/toolGroups";
import type { Tool } from "../types";
import { DockActionButton, DockLockBadge, DockToolButton } from "./DockButtons";
import { dockToolOf, SELECT_SPEC, TOOL_SPECS, type DockToolSpec } from "../engine/dockTools";
import { FlickButton } from "./FlickButton";
import type { OverflowMenuProps } from "./OverflowMenu";
import { ToolTray } from "./ToolTray";
import type { TooltipGroup } from "./Tooltip";
import { useGroupMemory } from "./useGroupMemory";

const specOf = (tool: Tool): DockToolSpec => TOOL_SPECS.find((spec) => spec.tool === tool) ?? SELECT_SPEC;

interface MoreButtonProps {
  readonly armed: DockToolSpec | null;
  readonly menuOpen: boolean;
  readonly onTool: (tool: Tool) => void;
  readonly onMenuOpenChange: (open: boolean) => void;
}

function MoreButton({ armed, menuOpen, onTool, onMenuOpenChange }: MoreButtonProps): ReactElement {
  return (
    <FlickButton icon={armed?.icon ?? "more"} label={armed ? `${armed.label} active, all tools` : "All tools"} active={menuOpen || armed !== null} isMore={armed !== null} expanded={menuOpen} slots={menuOpen ? null : MORE_FLICK} onTap={() => onMenuOpenChange(!menuOpen)} onFlick={onTool} />
  );
}

function PhoneHint({ text }: { readonly text: string | null }): ReactElement | null {
  return text ? <span key={text} className="dock-hint dock-hint--phone" role="status">{text}</span> : null;
}

interface PhoneToolsProps {
  readonly menu: OverflowMenuProps;
  readonly menuOpen: boolean;
  readonly hint: string | null;
  readonly extras: readonly PinSpec[];
  readonly instant: boolean;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly moreRef: RefObject<HTMLSpanElement | null>;
  readonly tip: TooltipGroup;
  readonly onTool: (tool: Tool) => void;
  readonly onAction: (action: OverflowAction) => void;
  readonly onMenuOpenChange: (open: boolean) => void;
}

export function PhoneTools({ menu, menuOpen, hint, extras: pins, instant, anchorRef, moreRef, tip, onTool, onAction, onMenuOpenChange }: PhoneToolsProps): ReactElement {
  const { tool, locked } = menu;
  const groups = useGroupMemory(tool);
  const row = phoneRow(groups);
  const extras = phoneExtras(pins);
  const onRow = row.includes(tool) || extras.some((pin) => pin.tool === tool);
  const isLocked = (candidate: Tool): boolean => locked && tool === candidate;
  const button = (spec: DockToolSpec) => <DockToolButton key={spec.tool} spec={spec} active={tool === spec.tool} locked={isLocked(spec.tool)} instant={instant} onTool={onTool} tip={tip} />;
  const group = (remembered: Tool, slots: readonly FlickSlot[]) => {
    const spec = specOf(remembered);
    const active = tool === remembered;
    return (
      <span key={slots[0]?.tool} className="dock-slot" data-dock-tool={remembered}>
        <FlickButton icon={spec.icon} label={spec.label} active={active} slots={menuOpen ? null : slots} onTap={() => (active ? onMenuOpenChange(!menuOpen) : onTool(remembered))} onFlick={onTool} />
        {isLocked(remembered) && <DockLockBadge />}
      </span>
    );
  };
  return (
    <>
      {button(SELECT_SPEC)}
      {button(specOf("pen"))}
      {group(groups.shape, SHAPE_FLICK)}
      {group(groups.line, LINE_FLICK)}
      {button(specOf("note"))}
      {extras.map((pin) => {
        const spec = dockToolOf(pin);
        return spec ? button(spec) : <DockActionButton key={pin.id} spec={pin} onAction={onAction} tip={tip} />;
      })}
      <span className="dock-rule" aria-hidden="true" />
      <span ref={moreRef} className="dock-slot" data-overflow-toggle="" data-dock-tool={onRow ? undefined : tool}>
        <MoreButton armed={onRow ? null : specOf(tool)} menuOpen={menuOpen} onTool={onTool} onMenuOpenChange={onMenuOpenChange} />
        {!onRow && locked && <DockLockBadge />}
      </span>
      {anchorRef.current && createPortal(menuOpen ? <ToolTray {...menu} /> : <PhoneHint text={phoneHint(tool, hint)} />, anchorRef.current)}
    </>
  );
}
