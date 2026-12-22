import type { ReactElement } from "react";
import { Icon } from "../primitives/icons";

export function BoardFilter({
  query,
  filtering,
  setQuery,
}: {
  readonly query: string;
  readonly filtering: boolean;
  readonly setQuery: (query: string) => void;
}): ReactElement {
  return (
    <div className="ws-search">
      <span className="ws-search__icon" aria-hidden="true">
        <Icon name="search" size={13} />
      </span>
      <input
        type="search"
        className="ws-search__input"
        value={query}
        placeholder="Filter boards…"
        aria-label="Filter boards"
        spellCheck={false}
        onChange={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Escape") e.stopPropagation();
        }}
      />
      {filtering && (
        <button
          type="button"
          className="ws-search__clear"
          aria-label="Clear filter"
          onClick={() => setQuery("")}
        >
          <Icon name="close" size={11} />
        </button>
      )}
    </div>
  );
}
