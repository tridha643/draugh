export interface Revision {
  readonly rev?: number;
  readonly label: string;
  readonly sha: string;
  readonly at?: string;
}

export function oldestFirst(revisions: readonly Revision[]): Revision[] {
  const reversed = revisions.toReversed();
  const allNumbered = reversed.every((revision) => Number.isFinite(revisionNumber(revision)));
  if (!allNumbered) return reversed;
  return reversed.toSorted((left, right) => revisionNumber(left) - revisionNumber(right));
}

function revisionNumber(revision: Revision): number {
  return Number(/\d+/.exec(revision.label)?.[0] ?? Number.NaN);
}
