import type { ReactElement, ReactNode } from "react";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";

export const TOOLBAR_GLYPHS = {
  alignLeft: "M4 3.5 v13 M7 6.5 h8 M7 13.5 h5",
  alignCenterX: "M10 3.5 v13 M5 6.5 h10 M7 13.5 h6",
  alignRight: "M16 3.5 v13 M5 6.5 h8 M8 13.5 h5",
  alignTop: "M3.5 4 h13 M6.5 7 v8 M13.5 7 v5",
  alignCenterY: "M3.5 10 h13 M6.5 5 v10 M13.5 7 v6",
  alignBottom: "M3.5 16 h13 M6.5 5 v8 M13.5 8 v5",
  distributeH: "M3.5 4 v12 M16.5 4 v12 M8.5 7 h3 v6 h-3 Z",
  distributeV: "M4 3.5 h12 M4 16.5 h12 M7 8.5 h6 v3 h-6 Z",
  backward: "M6 8 h8 v8 h-8 Z M9 8 V4 h8 v8 h-3",
  forward: "M9 4 h8 v8 h-8 Z M6 8 v8 h8",
  duplicate: "M7.5 7.5 h8 v8 h-8 Z M12.5 7.5 V4.5 h-8 v8 h3",
  delete: "M4.5 6 h11 M8 6 V4.5 h4 V6 M6 6 l0.8 9.5 h6.4 L14 6",
  resolve: "M4.5 10.5 L8.5 14.5 L15.5 6",
  fillNone: "M4.5 4.5 h11 v11 h-11 Z",
  fillHachure: "M4.5 4.5 h11 v11 h-11 Z M4.5 11 L11 4.5 M4.5 15.5 L15.5 4.5 M9 15.5 L15.5 9",
  fillCross: "M4.5 4.5 h11 v11 h-11 Z M4.5 11 L11 4.5 M4.5 15.5 L15.5 4.5 M9 15.5 L15.5 9 M9 4.5 L15.5 11 M4.5 4.5 L15.5 15.5 M4.5 9 L11 15.5",
  routeStraight: "M4.5 15.5 L15.5 4.5",
  routeCurved: "M4.5 15.5 Q5 5 15.5 4.5",
  routeElbow: "M4.5 15.5 H10 V4.5 H15.5",
  styleClean: "M4 14.5 C7 4.5, 12 15.5, 16 5.5",
  styleSketchy: "M4 13.8 C7.2 5, 11.6 15, 16 5.8 M4.6 15 C7.6 6.2, 12.4 16, 15.4 5",
} as const;

export function ToolbarGlyph({ d, solid = false }: { readonly d: string; readonly solid?: boolean }): ReactElement {
  return (
    <svg className="rig-tb__icon" width={20} height={20} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={d} fill={solid ? "currentColor" : "none"} fillOpacity={solid ? 0.85 : undefined} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface ToolbarButtonProps {
  readonly label: string;
  readonly tipText?: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly kbd?: string;
  readonly variant?: "dot" | "danger";
}

export function ToolbarButton({ label, tipText = label, pressed, onClick, children, kbd, variant }: ToolbarButtonProps): ReactElement {
  const tip = useTooltipGroup();
  const id = `rig:${label}`;
  const show = (): void => tip.enter(id, tipText, kbd);
  return (
    <span className="rig-tb__slot">
      <button
        type="button"
        className={variant ? `rig-tb__btn rig-tb__btn--${variant}` : "rig-tb__btn"}
        aria-label={label}
        aria-pressed={pressed}
        onClick={() => {
          tip.dismiss();
          onClick();
        }}
        onPointerEnter={show}
        onPointerLeave={() => tip.leave(id)}
        onFocus={show}
        onBlur={() => tip.leave(id)}
      >
        {children}
      </button>
      <TooltipBubble id={id} />
    </span>
  );
}

export function ToolbarDeleteButton({ onClick }: { readonly onClick: () => void }): ReactElement {
  return (
    <ToolbarButton variant="danger" label="Delete" kbd="⌫" onClick={onClick}>
      <ToolbarGlyph d={TOOLBAR_GLYPHS.delete} />
    </ToolbarButton>
  );
}
