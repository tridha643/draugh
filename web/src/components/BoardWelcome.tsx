import { memo, type ReactElement } from "react";
import { Icon } from "../primitives/icons";
import { Logo } from "./Logo";
import { AccountDialog, hasAccount } from "./LoginGate";
import type { IconName } from "../engine/iconPaths";
import type { WelcomeAction } from "../hooks/boardPanels";

interface Starter {
  readonly action: WelcomeAction;
  readonly icon: IconName;
  readonly label: string;
  readonly key: string;
}

const STARTERS: readonly Starter[] = [
  { action: "note", icon: "note", label: "Add a note", key: "N" },
  { action: "pen", icon: "pen", label: "Draw", key: "P" },
  { action: "text-to-diagram", icon: "diagram", label: "Text to diagram", key: "" },
  { action: "image", icon: "image", label: "Insert image", key: "9" },
];

interface BoardWelcomeProps {
  readonly readonly: boolean;
  readonly mod: string;
  readonly onAction: (action: WelcomeAction) => void;
}

export const BoardWelcome = memo(function BoardWelcome({ readonly, mod, onAction }: BoardWelcomeProps): ReactElement {
  return (
    <div className="board-welcome" data-board-welcome="">
      <div className="board-welcome__panel">
        <Logo size={36} />
        <div className="board-welcome__lede">
          <h2 className="board-welcome__title">{readonly ? "Nothing here yet." : "A fresh board."}</h2>{" "}
          <p className="board-welcome__body">
            {readonly ? "Cards will show up here as soon as an agent places them." : "Ask your agent to place a card here, or start it yourself."}
          </p>
        </div>
        {!readonly && (
          <div className="board-welcome__starters">
            {hasAccount() && (
              <AccountDialog
                label="Account"
                trigger={(show) => (
                  <button type="button" className="board-welcome__starter" data-welcome-action="agent" onPointerDown={(e) => e.stopPropagation()} onClick={show}>
                    <Icon name="send" size={16} />
                    <span>Connect an agent</span>
                  </button>
                )}
              />
            )}
            {STARTERS.map((s) => (
              <button key={s.action} type="button" className="board-welcome__starter" data-welcome-action={s.action} onPointerDown={(e) => e.stopPropagation()} onClick={() => onAction(s.action)}>
                <Icon name={s.icon} size={16} />
                <span>{s.label}</span>
                {s.key && <kbd>{s.key}</kbd>}
              </button>
            ))}
          </div>
        )}
        <div className="board-welcome__hints">
          <button type="button" className="board-welcome__hint" data-welcome-action="palette" onPointerDown={(e) => e.stopPropagation()} onClick={() => onAction("palette")}>
            <kbd>{mod}</kbd>
            <kbd>K</kbd>
            <span>Quick switcher</span>
          </button>
          <button type="button" className="board-welcome__hint" data-welcome-action="shortcuts" onPointerDown={(e) => e.stopPropagation()} onClick={() => onAction("shortcuts")}>
            <kbd>?</kbd>
            <span>Shortcuts</span>
          </button>
        </div>
      </div>
    </div>
  );
});
