import { MAX_IDEMPOTENCY_ENTRIES } from "./limits.ts";

// why: `null` stands for no Card, so a deleted Card differs from one this folder has yet to create.
type DesignVersion = string | null;

interface CardVersion<Base> {
  readonly base: Base;
  readonly body: string;
}

interface DesignRecord<Sent> {
  readonly versions: ReadonlyArray<DesignVersion>;
  readonly sent: Sent | null;
}

type SentVersion<Base> = CardVersion<Base | null>;

// why: an unconfirmed write can still land while the Card has the version it was based on. A new body competes with it for that version, but writing the same body again doesn't change the version, so only a replay settles it.
export const writeToReplay = <Base, Sent extends SentVersion<Base>>(
  sent: Sent | null,
  card: CardVersion<Base> | null,
  wanted: string,
): Sent | null => {
  if (sent === null || sent.base !== (card === null ? null : card.base)) return null;
  return card === null || card.body === wanted ? sent : null;
};

export const ownVersions = <Base>(
  { versions, sent }: DesignRecord<SentVersion<Base>>,
  card: CardVersion<Base> | null,
): ReadonlyArray<DesignVersion> => {
  const all = sent === null || versions.includes(sent.body) ? versions : [...versions, sent.body];
  return card === null ? all : all.filter((version) => version !== null);
};

export const decideDesignWrite = <Base>(
  record: DesignRecord<SentVersion<Base>>,
  card: CardVersion<Base> | null,
  wanted: string,
): "skip" | "write" | "refuse" => {
  const body = card === null ? null : card.body;
  if (body === wanted) return "skip";
  return ownVersions(record, card).includes(body) ? "write" : "refuse";
};

// why: a Board only remembers its latest idempotency keys, and each one took at least one step of its seq.
export const isReplayKept = (sentSeq: number, seq: number): boolean =>
  seq >= sentSeq && seq - sentSeq < MAX_IDEMPOTENCY_ENTRIES;

export interface FolderWatch {
  readonly seen: string | null;
  readonly synced: string | null;
  readonly pollsToRetry: number;
}

export const isSyncDue = ({ seen, synced, pollsToRetry }: FolderWatch, stamp: string): boolean =>
  stamp === seen && (stamp !== synced || pollsToRetry <= 0);
