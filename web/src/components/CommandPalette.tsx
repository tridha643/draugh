import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
import { boardCommands, filterCommands, stepIndex, type Command, type CommandContext } from "../engine/commands";
import { Icon } from "../primitives/icons";

interface CommandPaletteProps {
  readonly commands: readonly Command[];
  readonly onClose: () => void;
}

export function BoardCommandPalette({ context, onClose }: { readonly context: CommandContext; readonly onClose: () => void }): ReactElement {
  const commands = useMemo(() => boardCommands(context), [context]);
  return <CommandPalette commands={commands} onClose={onClose} />;
}

export function CommandPalette({ commands, onClose }: CommandPaletteProps): ReactElement {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const matches = useMemo(() => filterCommands(commands, query), [commands, query]);
  const index = Math.min(active, Math.max(0, matches.length - 1));
  const grouped = query.trim() === "";

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, matches]);

  const run = (command: Command | undefined): void => {
    if (!command) return;
    onClose();
    command.run();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    const step = e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey) ? 1 : e.key === "ArrowUp" || e.key === "Tab" ? -1 : 0;
    if (step !== 0) {
      e.preventDefault();
      setActive(stepIndex(index, step, matches.length));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : matches.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(matches[index]);
    } else if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="cmdk" data-command-palette="" onPointerDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      <div className="cmdk__scrim" onPointerDown={onClose} />
      <div className="cmdk__panel" role="dialog" aria-modal="true" aria-label="Quick switcher">
        <div className="cmdk__field">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            className="cmdk__input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={matches[index] ? `${listId}-${index}` : undefined}
            aria-label="Search cards, boards, and actions"
            placeholder="Jump to a card, board, or action…"
            autoComplete="off"
            enterKeyHint="go"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setActive(0);
            }}
          />
          <kbd className="cmdk__esc">esc</kbd>
        </div>
        <div ref={listRef} id={listId} className="cmdk__list" role="listbox" aria-label="Results">
          {matches.map((command, i) => (
            <div key={command.id} role="presentation">
              {grouped && matches[i - 1]?.group !== command.group && (
                <div className="cmdk__group" role="presentation">
                  {command.group}
                </div>
              )}
              <div
                id={`${listId}-${i}`}
                className="cmdk__item"
                role="option"
                aria-selected={i === index}
                data-command={command.id}
                onPointerMove={() => setActive(i)}
                onClick={() => run(command)}
              >
                <Icon name={command.icon} size={16} />
                <span className="cmdk__title">{command.title}</span>
                {command.current && <span className="cmdk__current">Current</span>}
                {command.group === "Actions" && command.hint ? (
                  <kbd className="cmdk__hint">{command.hint}</kbd>
                ) : (
                  <span className="cmdk__hint">{command.hint ?? (grouped ? "" : command.group)}</span>
                )}
              </div>
            </div>
          ))}
          {matches.length === 0 && (
            <div className="cmdk__empty" role="status">
              Nothing matches “{query.trim()}”
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
