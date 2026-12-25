import { referencedAssetNames, selectEvictions } from "../../domain/assets.ts";

interface AssetRow {
  readonly name: string;
  readonly size: number;
  readonly accessed_at: number;
}

export const workerEvictions = (
  rows: ReadonlyArray<AssetRow>,
  incoming: number,
  budget: number,
  cardContents: () => ReadonlyArray<string>,
): ReadonlyArray<string> | null => {
  const stored = rows.map(({ name, size, accessed_at }) => ({ name, bytes: size, accessedMs: accessed_at }));
  // why: a Worker's CPU time is short, so it reads every Card only once space runs out.
  if (selectEvictions(stored, incoming, budget, new Set())?.length === 0) return [];
  return selectEvictions(stored, incoming, budget, referencedAssetNames(cardContents()));
};
