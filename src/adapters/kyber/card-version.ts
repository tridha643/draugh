import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { baseVersionOf, type BaseVersion } from "../../domain/board-ids.ts";
import type { StoredCard } from "./records.ts";

export const writeVersionOf = (card: StoredCard | null | undefined) => card?.writeVersion ?? card?.baseVersion ?? null;

export const revisedBaseVersion = (current: StoredCard, next: StoredCard, sameBody: boolean): BaseVersion =>
  sameBody &&
  current.kind === next.kind &&
  current.title === next.title &&
  isDeepStrictEqual(current.kits, next.kits) &&
  isDeepStrictEqual(current.meta, next.meta)
    ? (current.writeVersion ?? current.baseVersion)
    : baseVersionOf(randomUUID());

export const versionedCard = (current: StoredCard | undefined, next: StoredCard): StoredCard => {
  if (!current) return next;
  const writeVersion = revisedBaseVersion(current, next, current.baseVersion === next.baseVersion);
  return { ...next, writeVersion };
};

export const cardSummary = ({ writeVersion, ...card }: StoredCard) => ({
  ...card,
  baseVersion: writeVersion ?? card.baseVersion,
});
