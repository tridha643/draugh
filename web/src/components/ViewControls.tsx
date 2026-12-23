import { memo, type ReactElement, type ReactNode, type RefObject } from "react";
import { IconButton } from "../primitives/icons";
import { shortcutLabel } from "../hooks/shortcutLabels";
import type { IconName } from "../engine/iconPaths";
import { TooltipBubble, useTooltipGroup, type TooltipGroup } from "./Tooltip";

interface ViewControlsProps {
  readonly zoom: string;
  readonly zoomRef?: RefObject<HTMLButtonElement | null>;
  readonly instant?: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomReset: () => void;
  readonly onFit: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly map?: ReactNode;
}

interface ViewButtonProps {
  readonly tip: TooltipGroup;
  readonly id: string;
  readonly icon: IconName;
  readonly name: string;
  readonly keys: string;
  readonly tipKeys?: string;
  readonly instant?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

function ViewButton({ tip, id, name, keys, tipKeys = keys, ...button }: ViewButtonProps): ReactElement {
  return (
    <span className="dock-slot" data-zoom-step={id.startsWith("zoom") ? "" : undefined}>
      <IconButton {...button} label={`${name} (${shortcutLabel(keys)})`} suppressTitle onTooltipEnter={() => tip.enter(id, name, shortcutLabel(tipKeys))} onTooltipLeave={() => tip.leave(id)} />
      <TooltipBubble id={id} />
    </span>
  );
}

export const ViewControls = memo(function ViewControls(p: ViewControlsProps): ReactElement {
  const tip = useTooltipGroup();
  const { instant } = p;
  return (
    <div className="view-controls" role="toolbar" aria-label="View">
      <ViewButton tip={tip} id="zoom-out" icon="minus" name="Zoom out" keys="⌘−" onClick={p.onZoomOut} />
      <span className="dock-slot">
        <button
          ref={p.zoomRef}
          type="button"
          className="zoom-readout"
          aria-label={`Zoom ${p.zoom}, reset to 100%`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            tip.dismiss();
            p.onZoomReset();
          }}
          onPointerEnter={() => tip.enter("zoom-reset", "Reset zoom", shortcutLabel("⌘0"))}
          onPointerLeave={() => tip.leave("zoom-reset")}
          onFocus={() => tip.enter("zoom-reset", "Reset zoom", shortcutLabel("⌘0"))}
          onBlur={() => tip.leave("zoom-reset")}
        >
          {p.zoom}
        </button>
        <TooltipBubble id="zoom-reset" />
      </span>
      <ViewButton tip={tip} id="zoom-in" icon="plus" name="Zoom in" keys="⌘=" tipKeys="⌘+" onClick={p.onZoomIn} />
      {!p.map && <ViewButton tip={tip} id="fit" icon="fit" name="Fit board" keys="⇧1" onClick={p.onFit} />}
      <span className="dock-rule" aria-hidden="true" />
      <ViewButton tip={tip} id="undo" icon="undo" name="Undo" keys="⌘Z" instant={instant} disabled={!p.canUndo} onClick={p.onUndo} />
      <ViewButton tip={tip} id="redo" icon="redo" name="Redo" keys="⌘⇧Z" instant={instant} disabled={!p.canRedo} onClick={p.onRedo} />
      {p.map}
    </div>
  );
});
