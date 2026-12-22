import { memo, type ReactElement, type RefObject } from "react";
import { IconButton } from "../primitives/icons";
import { shortcutLabel } from "../hooks/shortcutLabels";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";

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
}

export const ViewControls = memo(function ViewControls(p: ViewControlsProps): ReactElement {
  const tip = useTooltipGroup();
  return (
    <div className="view-controls" role="toolbar" aria-label="View">
      <span className="dock-slot" data-zoom-step="">
        <IconButton
          icon="minus"
          label={`Zoom out (${shortcutLabel("⌘−")})`}
          suppressTitle
          onClick={p.onZoomOut}
          onTooltipEnter={() => tip.enter("zoom-out", "Zoom out", shortcutLabel("⌘−"))}
          onTooltipLeave={() => tip.leave("zoom-out")}
        />
        <TooltipBubble id="zoom-out" />
      </span>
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
      <span className="dock-slot" data-zoom-step="">
        <IconButton
          icon="plus"
          label={`Zoom in (${shortcutLabel("⌘=")})`}
          suppressTitle
          onClick={p.onZoomIn}
          onTooltipEnter={() => tip.enter("zoom-in", "Zoom in", shortcutLabel("⌘+"))}
          onTooltipLeave={() => tip.leave("zoom-in")}
        />
        <TooltipBubble id="zoom-in" />
      </span>
      <span className="dock-slot">
        <IconButton
          icon="fit"
          label={`Fit board (${shortcutLabel("⇧1")})`}
          suppressTitle
          onClick={p.onFit}
          onTooltipEnter={() => tip.enter("fit", "Fit board", shortcutLabel("⇧1"))}
          onTooltipLeave={() => tip.leave("fit")}
        />
        <TooltipBubble id="fit" />
      </span>
      <span className="dock-rule" aria-hidden="true" />
      <span className="dock-slot">
        <IconButton
          icon="undo"
          label={`Undo (${shortcutLabel("⌘Z")})`}
          instant={p.instant}
          suppressTitle
          onClick={p.onUndo}
          disabled={!p.canUndo}
          onTooltipEnter={() => tip.enter("undo", "Undo", shortcutLabel("⌘Z"))}
          onTooltipLeave={() => tip.leave("undo")}
        />
        <TooltipBubble id="undo" />
      </span>
      <span className="dock-slot">
        <IconButton
          icon="redo"
          label={`Redo (${shortcutLabel("⌘⇧Z")})`}
          instant={p.instant}
          suppressTitle
          onClick={p.onRedo}
          disabled={!p.canRedo}
          onTooltipEnter={() => tip.enter("redo", "Redo", shortcutLabel("⌘⇧Z"))}
          onTooltipLeave={() => tip.leave("redo")}
        />
        <TooltipBubble id="redo" />
      </span>
    </div>
  );
});
