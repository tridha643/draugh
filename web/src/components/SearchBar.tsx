import { memo, useEffect, useRef, type ReactElement } from "react";
import { Icon } from "../primitives/icons";

interface SearchBarProps {
  readonly query: string;
  readonly matchCount: number;
  readonly totalCount: number;
  readonly onChange: (q: string) => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}

export const SearchBar = memo(function SearchBar({ query, matchCount, totalCount, onChange, onSubmit, onClose }: SearchBarProps): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);

  return (
    <div className="search-bar" data-search-bar="" onPointerDown={(e) => e.stopPropagation()}>
      <Icon name="search" size={14} />
      <input
        ref={inputRef}
        type="text"
        enterKeyHint="search"
        autoCapitalize="off"
        autoCorrect="off"
        className="search-bar__input"
        value={query}
        placeholder="Find card…"
        aria-label="Find card"
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
      <span className="search-bar__count" role="status">
        {!query.trim() ? totalCount : matchCount === 0 ? "No matches" : `${matchCount}/${totalCount}`}
      </span>
    </div>
  );
});
