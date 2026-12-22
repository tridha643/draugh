import type { CSSProperties, ReactElement } from "react";
import type { IconName } from "../engine/iconPaths";
import { flickOffset, type FlickSlot } from "../engine/toolFlick";
import { PIN_BY_ID } from "../engine/dockTools";
import { Icon } from "../primitives/icons";
import { useToolFlick, type ToolFlick } from "./useToolFlick";

interface FlickButtonProps {
  readonly icon: IconName;
  readonly label: string;
  readonly active: boolean;
  readonly expanded?: boolean;
  readonly isMore?: boolean;
  readonly slots: readonly FlickSlot[] | null;
  readonly onTap: () => void;
  readonly onFlick: (tool: FlickSlot["tool"]) => void;
}

function FlickChoices({ slots, aimed }: ToolFlick & { readonly slots: readonly FlickSlot[] }): ReactElement {
  return (
    <span className="tool-flick" data-aimed={aimed ?? undefined} aria-hidden="true">
      {slots.map(({ tool, angle }) => {
        const { x, y } = flickOffset(angle);
        const spec = PIN_BY_ID.get(tool);
        return spec && (
          <span key={tool} className="tool-flick__choice" data-aimed={aimed === tool || undefined} style={{ "--x": `${x}px`, "--y": `${y}px` } as CSSProperties}>
            <Icon name={spec.icon} />
            <span className="tool-flick__label">{spec.label}</span>
          </span>
        );
      })}
    </span>
  );
}

export function FlickButton({ icon, label, active, expanded, isMore, slots, onTap, onFlick }: FlickButtonProps): ReactElement {
  const { flick, handlers } = useToolFlick(slots, onFlick, onTap);
  return (
    <>
      <button type="button" className="icon-btn flick-btn" aria-label={label} aria-haspopup={expanded === undefined ? undefined : "menu"} aria-expanded={expanded} aria-pressed={expanded === undefined ? active : undefined} data-active={active || undefined} onContextMenu={(event) => event.preventDefault()} {...handlers}>
        <Icon name={icon} />
        {isMore && <span className="flick-btn__more" />}
      </button>
      {slots && flick && <FlickChoices slots={slots} aimed={flick.aimed} />}
    </>
  );
}
