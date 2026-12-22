/** The main board uses the workspace directory as its database key source, including for legacy imports. */
export const DEFAULT_BOARD_SLUG = "main";
export const DEFAULT_PROJECT_SLUG = "default";

export const COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/;
/** Only a real commit SHA can be read or reverted to; the offline fallback numbers its revisions `1 … N`. */
export const isCommitSha = (sha: string): boolean => COMMIT_SHA_RE.test(sha);
