import { isTouchScreen } from "../engine/device";
import { ShapeOptions } from "./ShapeOptions";
import { memo, useRef, useState, type ReactElement } from "react";
import { placeToolbar } from "../engine/toolbarPlacement";
import { SELECTION_TOOLBAR_CSS } from "./selectionToolbarCss";
import { type SelectionToolbarProps, toolbarModel, selectionToolbarPropsEqual } from "./selectionToolbarModel";
import { controlGroups } from "./toolbarGroups";
import { useToolbarMeasure } from "./useToolbarMeasure";

const STEM_CLEARANCE_PX = 32;
const STEM_CLEARANCE_TOUCH_PX = 62;

function viewportSize(viewport: SelectionToolbarProps["viewport"]): { readonly w: number; readonly h: number } {
  return {
    w: viewport?.w ?? (typeof window === "undefined" ? 1e5 : window.innerWidth),
    h: viewport?.h ?? (typeof window === "undefined" ? 1e5 : window.innerHeight),
  };
}

const stemClearance = (): number => (isTouchScreen() ? STEM_CLEARANCE_TOUCH_PX : STEM_CLEARANCE_PX);

export const SelectionToolbar = memo(function SelectionToolbar(props: SelectionToolbarProps): ReactElement | null {
  const { anchor, viewport, chromePx = 0, interacting = false, shapes, onStyle } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [optionsFor,setOptionsFor] = useState<string>();
  const model = toolbarModel(props, optionsFor);
  const { w: vw, h: vh } = viewportSize(viewport);
  const { size, avoid } = useToolbarMeasure(ref, model.visible, interacting, model.layoutKey, vw, vh);

  if (!model.visible) return null;
  const clearance = Math.max(shapes.length > 0 ? stemClearance() : 0, chromePx);
  const { x, y, below } = placeToolbar({ anchor, size, viewport: { w: vw, h: vh }, clearance, avoid });
  const toggleOptions = () => setOptionsFor(model.optionsOpen ? undefined : model.selectionKey);

  return (
    <>
      <style href="desk-selection-toolbar" precedence="default">
        {SELECTION_TOOLBAR_CSS}
      </style>
      <div
        className="rig-tb-anchor"
        data-interacting={interacting || undefined}
        aria-hidden={interacting || undefined}
        inert={interacting}
        style={{ transform: `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)` }}
      >
        <div
          ref={ref}
          className="rig-tb"
          style={{ maxWidth: Math.max(0, vw - 16) }}
          role="toolbar"
          aria-label="Selection"
          data-placement={below ? "below" : "above"}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div className="rig-tb__controls">{controlGroups(props, model, toggleOptions)}</div>
          {model.optionsOpen && onStyle && <ShapeOptions shapes={shapes} onPick={onStyle}/>}
        </div>
      </div>
    </>
  );
}, selectionToolbarPropsEqual);
