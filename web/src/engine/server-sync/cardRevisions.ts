import { isObj } from "../loose";
import { optionalString, readString, toArray } from "./wireFields";

export interface Revision {
  readonly rev?: number;
  readonly label: string;
  readonly sha: string;
  readonly at?: string;
}

function toRevisions(raw: unknown): Revision[] {
  const list = isObj(raw) ? toArray(raw.revisions ?? raw.history) : toArray(raw);
  return list.filter(isObj).map((entry, index) => ({
    rev: typeof entry.rev === "number" && Number.isSafeInteger(entry.rev) && entry.rev > 0 ? entry.rev : undefined,
    label: readString(entry.label, `v${list.length - index}`),
    sha: readString(entry.sha ?? entry.commit, String(index + 1)),
    at: optionalString(entry.at ?? entry.timestamp),
  }));
}

function numberedRevisions(count: number): Revision[] {
  return Array.from({ length: Math.max(1, count) }, (_, index) => ({
    label: `v${index + 1}`,
    sha: String(index + 1),
  }));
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

export function revisionHistory(raw: unknown, latestRev: number): Revision[] {
  const revisions = toRevisions(raw);
  return revisions.length > 0 ? oldestFirst(revisions) : numberedRevisions(latestRev);
}
