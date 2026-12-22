import { useEffect, useRef, useState, type ReactElement } from "react";
import { Icon } from "../primitives/icons";
import type { IconName } from "../engine/iconPaths";
import { useRovingMenu } from "./useRovingMenu";
import { SIDEBAR_ROWS } from "./sidebarRowKeys";

export function SidebarIconButton({
  icon,
  label,
  onClick,
  disabled = false,
  expanded,
  className = "ws-icon-btn",
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly className?: string;
}): ReactElement {
  return (
    <button
      type="button"
      className={className}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      aria-haspopup={expanded !== undefined ? "menu" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

interface SidebarActionMenuProps {
  readonly label: string;
  readonly settleAction?: { readonly settled: boolean; readonly onToggle: () => void };
  readonly onRename: () => void;
  readonly onDelete?: () => void;
  readonly onClose: () => void;
}

export function SidebarActionMenu({ label, settleAction, onRename, onDelete, onClose }: SidebarActionMenuProps): ReactElement {
  const [armedDelete, setArmedDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const onMenuKey = useRovingMenu(menuRef);
  useEffect(() => {
    const opener = menuRef.current?.parentElement?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    const rail = menuRef.current?.closest("nav");
    return () => {
      if (document.activeElement !== document.body) return;
      const next = opener?.isConnected ? opener : (rail?.querySelector<HTMLElement>('.ws-board__open[aria-current="page"]') ?? rail?.querySelector<HTMLElement>(SIDEBAR_ROWS));
      next?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      ref={menuRef}
      className="ws-menu"
      role="menu"
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        } else onMenuKey(e);
      }}
    >
      {settleAction && (
        <button
          type="button"
          className="ws-menu__item"
          role="menuitem"
          data-action={settleAction.settled ? "reopen" : "settle"}
          onClick={() => {
            onClose();
            settleAction.onToggle();
          }}
        >
          <Icon name={settleAction.settled ? "undo" : "check"} size={13} />
          <span>{settleAction.settled ? "Reopen board" : "Settle board"}</span>
        </button>
      )}
      <button
        type="button"
        className="ws-menu__item"
        role="menuitem"
        onClick={() => {
          onClose();
          onRename();
        }}
      >
        <Icon name="pen" size={13} />
        <span>Rename</span>
      </button>
      {onDelete && (
        <>
          <div className="ws-menu__sep" role="separator" />
          <button
            type="button"
            className="ws-menu__item ws-menu__item--danger"
            role="menuitem"
            data-armed={armedDelete || undefined}
            onClick={() => {
              if (!armedDelete) {
                setArmedDelete(true);
                return;
              }
              onClose();
              onDelete();
            }}
          >
            <Icon name="close" size={13} />
            <span>{armedDelete ? "Confirm delete" : "Delete"}</span>
          </button>
        </>
      )}
    </div>
  );
}
