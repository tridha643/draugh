/** `items.map(transform)`, but the same array when every item came back unchanged, so memoized readers skip it. */
export function mapPreservingIdentity<T>(items: readonly T[], transform: (item: T) => T): readonly T[] {
  let changed = false;
  const mapped = items.map((item) => {
    const next = transform(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? mapped : items;
}
