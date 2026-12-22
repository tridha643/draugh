import { memo, type ReactElement } from "react";
import type { ConnectionStatus } from "../types";
import { PALETTES, type Palette } from "../../../src/domain/board-values";
import { TooltipBubble, useTooltipGroup } from "./Tooltip";

export const PALETTE_LABELS: Record<Palette, string> = { light: "Light", peach: "Cream Peach", black: "Pure Black", night: "Night Indigo" };
const STATUS_LABELS: Record<ConnectionStatus, string> = {
  live: "Live — synced with Draugh",
  connecting: "Connecting to Draugh…",
  reconnecting: "Reconnecting to Draugh…",
  offline: "Offline — local sample board",
  denied: "No access — sign in with an account this server allows",
};
const STATUS_WORDS: Record<ConnectionStatus, string> = { live: "Live", connecting: "Connecting", reconnecting: "Retrying", offline: "Offline", denied: "No access" };

export const PaletteSwitcher = memo(function PaletteSwitcher({
  palette,
  onPalette,
  status,
}: {
  palette: Palette;
  onPalette: (p: Palette) => void;
  status: ConnectionStatus;
}): ReactElement {
  const tip = useTooltipGroup();
  return (
    <div className="palette-switcher" data-toolbar-avoid="">
      <div className="palette-dots" role="radiogroup" aria-label="Surface palette">
        {PALETTES.map((p) => (
          <span key={p} className="dock-slot">
            <button
              type="button"
              role="radio"
              aria-checked={palette === p}
              className={`palette-dot palette-dot--${p}`}
              aria-label={PALETTE_LABELS[p]}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                tip.dismiss();
                onPalette(p);
              }}
              onPointerEnter={() => tip.enter(`pal-${p}`, PALETTE_LABELS[p])}
              onPointerLeave={() => tip.leave(`pal-${p}`)}
              onFocus={() => tip.enter(`pal-${p}`, PALETTE_LABELS[p])}
              onBlur={() => tip.leave(`pal-${p}`)}
            />
            <TooltipBubble id={`pal-${p}`} />
          </span>
        ))}
      </div>
      <span className="dock-rule" aria-hidden="true" />
      <span className="status" data-status={status} title={STATUS_LABELS[status]} role="status" aria-label={STATUS_LABELS[status]}>
        <span className={`status-dot status-dot--${status}`} />
        {STATUS_WORDS[status]}
      </span>
    </div>
  );
});
