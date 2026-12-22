import { memo, type ReactElement } from "react";
import { ICON_PATHS, type IconName } from "../engine/iconPaths";

export type { IconName };

export const Icon = memo(function Icon({ name, size = 20, filled = false }: { readonly name: IconName; readonly size?: number; readonly filled?: boolean }): ReactElement {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={ICON_PATHS[name]} fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
});

/** Icon names a `MorphIcon` can show: any glyph, or the indeterminate `spinner`. */
export type MorphName = IconName | "spinner";

/**
 * One slot that swaps between a few contextual icons (Copy → Check, Send → Spinner → Sent). Every icon stays mounted
 * and stacked, so the outgoing one blurs and shrinks away while the incoming one scales up into the same spot.
 */
export const MorphIcon = memo(function MorphIcon({ name, names, size = 20 }: { readonly name: MorphName; readonly names: readonly MorphName[]; readonly size?: number }): ReactElement {
  return (
    <span className="icon-morph" style={{ width: size, height: size }} aria-hidden="true">
      {names.map((n) => (
        <span key={n} className="icon-morph__item" data-on={n === name || undefined}>
          {n === "spinner" ? <span className="icon-morph__spinner" /> : <Icon name={n} size={size} />}
        </span>
      ))}
    </span>
  );
});

export interface IconButtonProps {
  readonly icon: IconName;
  readonly label: string;
  readonly onClick: () => void;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly suppressTitle?: boolean;
  readonly instant?: boolean;
  readonly onTooltipEnter?: () => void;
  readonly onTooltipLeave?: () => void;
}

export const IconButton = memo(function IconButton({
  icon,
  label,
  onClick,
  active = false,
  disabled = false,
  className = "",
  suppressTitle = false,
  instant = false,
  onTooltipEnter,
  onTooltipLeave,
}: IconButtonProps): ReactElement {
  return (
    <button
      type="button"
      className={className ? `icon-btn ${className}` : "icon-btn"}
      title={suppressTitle ? undefined : label}
      aria-label={label}
      aria-pressed={active || undefined}
      data-active={active || undefined}
      data-instant={instant || undefined}
      disabled={disabled}
      onClick={() => {
        onTooltipLeave?.();
        onClick();
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        onTooltipLeave?.();
      }}
      onPointerEnter={onTooltipEnter}
      onPointerLeave={onTooltipLeave}
      onFocus={onTooltipEnter}
      onBlur={onTooltipLeave}
    >
      <Icon name={icon} />
    </button>
  );
});
