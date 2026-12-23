import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { baseVersionOf, type BaseVersion } from "../../domain/board-ids.ts";
import type { StoredCard } from "./records.ts";

export const writeVersionOf = (card: StoredCard | null | undefined) => card?.writeVersion ?? card?.baseVersion ?? null;

export const revisedBaseVersion = (
  current: StoredCard | undefined,
  next: StoredCard,
  sameBody: boolean,
): BaseVersion => {
  if (!current) return next.rev === 1 ? next.baseVersion : baseVersionOf(randomUUID());
  const unchanged =
    sameBody &&
    current.kind === next.kind &&
    current.title === next.title &&
    isDeepStrictEqual(current.kits, next.kits) &&
    isDeepStrictEqual(current.meta, next.meta);
  return unchanged ? (current.writeVersion ?? current.baseVersion) : baseVersionOf(randomUUID());
};

export const versionedCard = (current: StoredCard | undefined, next: StoredCard): StoredCard => {
  const writeVersion = revisedBaseVersion(current, next, current?.baseVersion === next.baseVersion);
  return writeVersion === next.baseVersion ? next : { ...next, writeVersion };
};

export const cardSummary = ({ writeVersion, ...card }: StoredCard) => ({
  ...card,
  baseVersion: writeVersion ?? card.baseVersion,
});
