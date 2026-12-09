/**
 * ARIA menu keyboard model: ArrowDown / ArrowUp move one item and wrap, Home / End jump to the ends. `current` is
 * the focused item's index, or -1 when focus is elsewhere (Down then lands on the first item, Up on the last).
 * Returns the index to focus, or null when the key is not a menu key or there are no items.
 */
export function rovingIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return current < 0 ? 0 : (current + 1) % count;
  if (key === "ArrowUp") return current < 0 ? count - 1 : (current - 1 + count) % count;
  return null;
}
