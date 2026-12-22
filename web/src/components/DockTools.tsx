import type { ReactElement } from "react";
import type { OverflowAction, PinSpec } from "../engine/dockPins";
import { shortcutLabel } from "../hooks/shortcutLabels";
import type { Tool } from "../types";
import { DockActionButton, DockKeyHint, DockLockBadge, DockToolButton } from "./DockButtons";
import { CORE_TOOLS, dockToolOf, type DockToolSpec } from "../engine/dockTools";
import { IconButton } from "../primitives/icons";
import { TooltipBubble, type TooltipGroup } from "./Tooltip";

interface DockToolsProps {
  readonly tool: Tool;
  readonly extras: readonly PinSpec[];
  readonly armed: DockToolSpec | null;
  readonly locked: boolean;
  readonly instant: boolean;
  readonly tip: TooltipGroup;
  readonly onTool: (tool: Tool) => void;
  readonly onAction: (action: OverflowAction) => void;
  readonly onOpenMenu: () => void;
}

export function DockTools({ tool, extras, armed, locked, instant, tip, onTool, onAction, onOpenMenu }: DockToolsProps): ReactElement {
  return (
    <>
      {CORE_TOOLS.map((spec) => (
        <DockToolButton key={spec.tool} spec={spec} active={tool === spec.tool} locked={locked && tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />
      ))}
      {extras.map((pin) => {
        const spec = dockToolOf(pin);
        if (!spec) return <DockActionButton key={pin.id} spec={pin} onAction={onAction} tip={tip} />;
        return <DockToolButton key={pin.id} spec={spec} active={tool === spec.tool} locked={locked && tool === spec.tool} instant={instant} onTool={onTool} tip={tip} />;
      })}
      {armed && (
        <span className="dock-slot dock-slot--armed" data-armed-tool={armed.tool} data-dock-tool={armed.tool} data-locked={locked || undefined}>
          <IconButton
            icon={armed.icon}
            label={`${armed.label} armed`}
            active
            instant={instant}
            suppressTitle
            onClick={() => {
              tip.dismiss();
              onOpenMenu();
            }}
            onTooltipEnter={() => (locked ? tip.enter("armed", `${armed.label} · locked`, "Q unlocks") : tip.enter("armed", armed.label, shortcutLabel(armed.key) || undefined))}
            onTooltipLeave={() => tip.leave("armed")}
          />
          {locked ? <DockLockBadge /> : <DockKeyHint shortcut={armed.key} />}
          <TooltipBubble id="armed" />
        </span>
      )}
    </>
  );
}
