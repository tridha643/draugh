/** One board snapshot (a git commit) in the Activity drawer, newest first from `GET /v1/board/history`. */
export interface BoardSnapshot {
  readonly sha: string;
  readonly shortSha: string;
  readonly message: string;
  readonly author: string;
  readonly at: string;
  readonly isHead: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const SHA_RE = /^[0-9a-f]{7,64}$/;

/** Wire → snapshots; entries without a valid SHA are dropped. */
export function toSnapshots(raw: unknown): BoardSnapshot[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v): BoardSnapshot[] => {
    if (!isObj(v) || !SHA_RE.test(str(v.sha))) return [];
    const sha = str(v.sha);
    return [{ sha, shortSha: str(v.shortSha) || sha.slice(0, 7), message: str(v.message), author: str(v.author), at: str(v.at), isHead: v.isHead === true }];
  });
}

const LABELS: readonly (readonly [RegExp, (m: RegExpExecArray) => string])[] = [
  [/^canvas$/, () => "Edited canvas"],
  [/^canvas draw$/, () => "Agent drew on canvas"],
  [/^place (\S+)$/, (m) => `Moved ${m[1]}`],
  [/^delete (\S+)$/, (m) => `Deleted ${m[1]}`],
  [/^mark (\S+)$/, (m) => `Note ${m[1]}`],
  [/^palette (\S+)$/, (m) => `Palette → ${m[1]}`],
  [/^(connect|disconnect) (\S+) -> (\S+)$/, (m) => `${m[1] === "connect" ? "Connected" : "Disconnected"} ${m[2]} → ${m[3]}`],
  [/^revert (\S+) to ([0-9a-f]{7})[0-9a-f]*$/, (m) => `Reverted ${m[1]} to ${m[2]}`],
  [/^restore snapshot (\S+)$/, (m) => `Restored snapshot ${m[1]}`],
];

/** Commit subject → short human summary; card-write messages pass through with a capital first letter. */
export function snapshotLabel(message: string): string {
  for (const [re, format] of LABELS) {
    const m = re.exec(message);
    if (m) return format(m);
  }
  const text = message.trim() || "Update";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `just now`, `5m ago`, `3h ago`, `2d ago`, then the ISO date. */
export function relativeTime(at: string, now: number): string {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, (now - t) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  if (s < 7 * 86_400) return `${Math.round(s / 86_400)}d ago`;
  return new Date(t).toISOString().slice(0, 10);
}
