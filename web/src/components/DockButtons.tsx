import { memo, type ReactElement } from "react";
import type { Tool } from "../types";
import { Icon, IconButton } from "../primitives/icons";
import type { OverflowAction, PinSpec } from "../engine/dockPins";
import { shortcutLabel } from "../hooks/shortcutLabels";
import { TooltipBubble, type TooltipGroup } from "./Tooltip";
import type { DockToolSpec } from "../engine/dockTools";

interface DockToolButtonProps {
  readonly spec: DockToolSpec;
  readonly active: boolean;
  readonly locked: boolean;
  readonly instant: boolean;
  readonly onTool: (t: Tool) => void;
  readonly tip: TooltipGroup;
}

export const DockLockBadge = (): ReactElement => (
  <span className="dock-lock" aria-hidden="true">
    <Icon name="lock" size={10} />
  </span>
);

export const DockKeyHint = ({ shortcut }: { readonly shortcut: string }): ReactElement | null =>
  shortcut.length === 1 ? (
    <span className="dock-key" aria-hidden="true">
      {shortcut}
    </span>
  ) : null;

export const DockToolButton = memo(function DockToolButton({ spec, active, locked, instant, onTool, tip }: DockToolButtonProps): ReactElement {
  return (
    <span className="dock-slot" data-dock-tool={spec.tool} data-locked={locked || undefined}>
      <IconButton
        icon={spec.icon}
        label={spec.key ? `${spec.label} (${shortcutLabel(spec.key)})` : spec.label}
        active={active}
        instant={instant}
        suppressTitle
        onClick={() => {
          tip.dismiss();
          onTool(spec.tool);
        }}
        onTooltipEnter={() => (locked ? tip.enter(spec.tool, `${spec.label} · locked`, "Q unlocks") : tip.enter(spec.tool, spec.label, shortcutLabel(spec.key)))}
        onTooltipLeave={() => tip.leave(spec.tool)}
      />
      {locked ? <DockLockBadge /> : <DockKeyHint shortcut={spec.key} />}
      <TooltipBubble id={spec.tool} />
    </span>
  );
});

export const DockActionButton = memo(function DockActionButton({ spec, onAction, tip }: { readonly spec: PinSpec; readonly onAction: (a: OverflowAction) => void; readonly tip: TooltipGroup }): ReactElement {
  return (
    <span className="dock-slot" data-pinned-action={spec.id}>
      <IconButton
        icon={spec.icon}
        label={spec.key ? `${spec.label} (${shortcutLabel(spec.key)})` : spec.label}
        suppressTitle
        onClick={() => {
          tip.dismiss();
          onAction(spec.id as OverflowAction);
        }}
        onTooltipEnter={() => tip.enter(spec.id, spec.label, spec.key && shortcutLabel(spec.key))}
        onTooltipLeave={() => tip.leave(spec.id)}
      />
      <TooltipBubble id={spec.id} />
    </span>
  );
});
