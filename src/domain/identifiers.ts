export const DEFAULT_BOARD_SLUG = "main";
export const DEFAULT_PROJECT_SLUG = "default";

export const COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/u;
export const isCommitSha = (sha: string): boolean => COMMIT_SHA_RE.test(sha);
