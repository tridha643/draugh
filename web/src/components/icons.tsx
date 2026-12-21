import { memo, type ReactElement } from "react";

const PATHS = {
  select: "M5 3.5 L5 15 L8.2 12 L10.4 16.5 L12.2 15.6 L10 11.2 L14.5 11 Z",
  highlighter: "M4 13 L6 11 V9 L12.5 2.5 L17.5 7.5 L11 14 H9 L7 16 Z M6 9 L11 14 M3 18 H12",
  pen: "M4 16 L4.6 12.8 L13 4.4 a1.6 1.6 0 0 1 2.3 0 l0.3 0.3 a1.6 1.6 0 0 1 0 2.3 L7.2 15.4 Z M11.6 5.8 L14.2 8.4",
  arrow: "M4.5 15.5 L15.5 4.5 M9 4.5 L15.5 4.5 L15.5 11",
  note: "M4 4.5 h12 v8 h-5.5 L7 16 v-3.5 H4 Z",
  plus: "M10 4.5 v11 M4.5 10 h11",
  minus: "M4.5 10 h11",
  tuck: "M5.5 8 L10 12.5 L14.5 8",
  untuck: "M5.5 12 L10 7.5 L14.5 12",
  hand: "M7 10.5 V5.5 a1.2 1.2 0 0 1 2.4 0 V9.5 V4.5 a1.2 1.2 0 0 1 2.4 0 V9.5 V5.5 a1.2 1.2 0 0 1 2.4 0 V11.5 c0 3 -1.8 5 -4.6 5 c-2 0 -3.1 -0.9 -4.2 -2.6 L4.2 11.4 a1.2 1.2 0 0 1 2 -1.3 Z",
  rect: "M4 5 h12 v10 h-12 Z",
  oval: "M10 4.8 c3.6 0 6 2.3 6 5.2 s-2.4 5.2 -6 5.2 s-6 -2.3 -6 -5.2 s2.4 -5.2 6 -5.2 Z",
  line: "M4.5 15.5 L15.5 4.5",
  text: "M5 5 h10 M10 5 v11 M8 16 h4",
  erase: "M8.2 16 L4.4 12.2 a1.4 1.4 0 0 1 0 -2 L10.6 4 a1.4 1.4 0 0 1 2 0 L16 7.4 a1.4 1.4 0 0 1 0 2 L9.4 16 Z M7 7.6 L12.4 13 M8.2 16 H16",
  fit: "M4 8 V4 h4 M12 4 h4 v4 M16 12 v4 h-4 M8 16 H4 v-4",
  undo: "M7.5 6 L4.5 9 L7.5 12 M4.5 9 h7 a4 4 0 0 1 0 8 h-2",
  redo: "M12.5 6 L15.5 9 L12.5 12 M15.5 9 h-7 a4 4 0 0 0 0 8 h2",
  expand: "M11.5 4.5 h4 v4 M15.5 4.5 L10.5 9.5 M8.5 15.5 h-4 v-4 M4.5 15.5 L9.5 10.5",
  live: "M3.5 5 h13 v9 h-13 Z M7.5 16.5 h5",
  image: "M4 4.5 h12 v11 h-12 Z M4 13 L8 9.5 L11 12 L13 10.5 L16 13 M12.5 7.5 h0.01",
  desktop: "M3.5 4.5 h13 v8.5 h-13 Z M8 16 h4 M10 13 v3",
  mobile: "M6.5 3.5 h7 v13 h-7 Z M9.2 14.5 h1.6",
  copy: "M7.5 7.5 h8 v8 h-8 Z M12.5 7.5 V4.5 h-8 v8 h3",
  external: "M11 4.5 h4.5 V9 M15.5 4.5 L9 11 M13.5 12 v3.5 h-9 v-9 H8",
  close: "M5.5 5.5 L14.5 14.5 M14.5 5.5 L5.5 14.5",
  history: "M4.6 10 a5.4 5.4 0 1 0 1.6 -3.8 M4.6 4.4 v2.6 h2.6 M10 7.2 v3.1 l2.1 1.3",
  timeline: "M5.5 3.5 v13 M4 6 h3 M4 10 h3 M4 14 h3 M9.5 6 h6.5 M9.5 10 h4.5 M9.5 14 h6.5",
  check: "M4.5 10.5 L8.2 14 L15.5 6",
  redpen: "M4 16 L4.6 12.8 L13 4.4 a1.6 1.6 0 0 1 2.3 0 l0.3 0.3 a1.6 1.6 0 0 1 0 2.3 L7.2 15.4 Z M3.5 17.5 h6",
  lock: "M6.5 9 V7 a3.5 3.5 0 0 1 7 0 V9 M5 9 h10 v7.5 h-10 Z M10 12 v2",
  diamond: "M10 3.5 L16.5 10 L10 16.5 L3.5 10 Z",
  more: "M9 4.8 a1 1 0 1 0 2 0 a1 1 0 1 0 -2 0 M9 10 a1 1 0 1 0 2 0 a1 1 0 1 0 -2 0 M9 15.2 a1 1 0 1 0 2 0 a1 1 0 1 0 -2 0",
  frame: "M6.5 3.5 v13 M13.5 3.5 v13 M3.5 6.5 h13 M3.5 13.5 h13",
  embed: "M7.5 6 L3.5 10 L7.5 14 M12.5 6 L16.5 10 L12.5 14",
  autoshape: "M3.5 14.5 c1.6 -3.6 3.4 -3.6 4.4 -1 s2.6 2.2 3.8 -1.6 M12 4 h4.5 v4.5 h-4.5 Z",
  laser: "M3.5 16.5 L10.5 9.5 M13 3.5 v2.4 M16.5 7 h-2.4 M15.5 4.5 l-1.6 1.6 M11.8 8.2 l1.2 -1.2",
  bucket: "M4 9.5 L9.5 4 L15 9.5 L9.5 15 Z M4 9.5 h11 M16.6 13.6 c0 1 -0.5 1.7 -1.1 1.7 s-1.1 -0.7 -1.1 -1.7 l1.1 -1.9 Z",
  lasso: "M10 3.8 c3.9 0 6.6 1.9 6.6 4.3 s-2.7 4.3 -6.6 4.3 s-6.6 -1.9 -6.6 -4.3 s2.7 -4.3 6.6 -4.3 Z M6.2 11.4 c-1.1 1.4 -0.6 3 1.4 3.4 M7.6 14.8 l-1.2 1.8",
  diagram: "M3.5 4 h5 v4 h-5 Z M11.5 12 h5 v4 h-5 Z M6 8 v6 h5.5",
  mermaid: "M3.5 4.5 h4.5 v3 h-4.5 Z M12 4.5 h4.5 v3 h-4.5 Z M7.8 12.5 h4.4 v3 h-4.4 Z M5.8 7.5 L10 12.5 M14.2 7.5 L10 12.5",
  compare: "M3 4h14v12H3z M10 2v16 M13 7h1 M13 10h1 M13 13h1",
  float: "M3 4h14v4 M3 4v12h5 M10 10h7v6h-7z",
  ask: "M5 3.5h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-5l-4 3v-3H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z M8.3 7.4a1.8 1.8 0 1 1 2.6 1.5c-.7.4-.9.7-.9 1.2 M10 12h.01",
  moodboard: "M3 3h6v8H3z M11 3h6v5h-6z M3 13h6v4H3z M11 10h6v7h-6z",
  wireframe: "M3.5 4.5 h13 v11 h-13 Z M3.5 8 h13 M6 10.5 h4 M6 12.8 h6.5",
  pin: "M8 3.5 h4 l-0.5 4.5 l2.5 2.5 v1 h-8 v-1 l2.5 -2.5 Z M10 11.5 v5",
  map: "M3.5 5 L8 3.5 L12 5 L16.5 3.5 V15 L12 16.5 L8 15 L3.5 16.5 Z M8 3.5 V15 M12 5 v11.5",
  reader: "M4.5 5 h11 M4.5 8.5 h11 M4.5 12 h7.5 M4.5 15.5 h9.5",
  inspect: "M10 3 v3.5 M10 13.5 V17 M3 10 h3.5 M13.5 10 H17 M6.5 10 a3.5 3.5 0 1 0 7 0 a3.5 3.5 0 1 0 -7 0",
  fork: "M6 6.4 V13.6 M14 7.4 c0 3.6 -8 2.6 -8 6.2 M4.6 5 a1.4 1.4 0 1 0 2.8 0 a1.4 1.4 0 1 0 -2.8 0 M4.6 15 a1.4 1.4 0 1 0 2.8 0 a1.4 1.4 0 1 0 -2.8 0 M12.6 6 a1.4 1.4 0 1 0 2.8 0 a1.4 1.4 0 1 0 -2.8 0",
  play: "M7 5 L15 10 L7 15 Z",
  sidebar: "M3.5 4.5 h13 v11 h-13 Z M8.5 4.5 v11",
  prev: "M12.5 5.5 L8 10 L12.5 14.5",
  next: "M7.5 5.5 L12 10 L7.5 14.5",
  back: "M9 6 L5 10 L9 14 M5 10 h10",
  tree: "M3.5 5 h4 v3.5 h-4 Z M12.5 5 h4 v3.5 h-4 Z M12.5 12 h4 v3.5 h-4 Z M7.5 6.75 h5 M10 6.75 v7 h2.5",
  search: "M9 4.5 a4.5 4.5 0 1 0 0 9 a4.5 4.5 0 1 0 0 -9 M12.4 12.4 L16 16",
  share: "M10 12.5 V3.8 M6.8 7 L10 3.8 L13.2 7 M5 10.5 v5.5 h10 v-5.5",
  upload: "M10 3.8 v8.6 M6.8 7 L10 3.8 L13.2 7 M4.5 15.8 h11",
  download: "M10 3.8 v8.6 M6.8 9.2 L10 12.4 L13.2 9.2 M4.5 15.8 h11",
  send: "M3.5 9.8 L16.5 4.2 L12.2 16.5 L9.8 11.4 Z M16.5 4.2 L9.8 11.4",
} as const;

export type IconName = keyof typeof PATHS;

export const Icon = memo(function Icon({ name, size = 20, filled = false }: { readonly name: IconName; readonly size?: number; readonly filled?: boolean }): ReactElement {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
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
