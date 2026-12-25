// why: `null` stands for no Card, so a deleted Card differs from one this folder has yet to create.
export type DesignVersion = string | null;

export const decideDesignWrite = (
  published: ReadonlyArray<DesignVersion>,
  current: DesignVersion,
  wanted: DesignVersion,
): "skip" | "write" | "refuse" => {
  if (current === wanted) return "skip";
  return published.includes(current) ? "write" : "refuse";
};

export interface FolderWatch {
  readonly seen: string | null;
  readonly synced: string | null;
  readonly pollsToRetry: number;
}

export const isSyncDue = ({ seen, synced, pollsToRetry }: FolderWatch, stamp: string): boolean =>
  stamp === seen && (stamp !== synced || pollsToRetry <= 0);
