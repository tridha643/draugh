/**
 * Two agents and a human changing one open human mark (`src/control/marks.ts`), and each agent reading its review
 * feedback (`src/control/feedback.ts`).
 *
 * Every write takes two steps, because `resolveMark` and `updateMark` read the mark to check who may change it, then
 * write in a later transaction. The write must start from the latest mark, as the store's `updateMark` does. Starting
 * from `read` instead loses replies and reopens resolved marks. Reading feedback moves the cursor without yielding in
 * between, so it's one step.
 *
 * Left out: agent notes, several marks, repeat acks, deleted targets, and board restores.
 */
type Agent = "claude" | "codex";
type Writer = Agent | "resolver" | "editor";
interface Mark {
  resolved: boolean;
  edited: boolean;
  claudeAcked: boolean;
  codexAcked: boolean;
  seq: number;
  feedbackSeq: number;
}

const fresh: Mark = { resolved: false, edited: false, claudeAcked: false, codexAcked: false, seq: 1, feedbackSeq: 1 };
let mark: Mark = fresh;
let read: Record<Writer, Mark | null> = { claude: null, codex: null, resolver: null, editor: null };
let done: Record<Writer, boolean> = { claude: false, codex: false, resolver: false, editor: false };
let cursor: Record<Agent, number> = { claude: 0, codex: 0 };
let deliveries: Record<Agent, number> = { claude: 0, codex: 0 };

const changed = (latest: Mark, writer: Writer): Mark => {
  const seq = latest.seq + 1;
  if (writer === "claude") return { ...latest, claudeAcked: true, seq };
  if (writer === "codex") return { ...latest, codexAcked: true, seq };
  if (writer === "resolver") return { ...latest, resolved: true, seq };
  return { ...latest, edited: true, seq, feedbackSeq: seq };
};

export const startWrite = (writer: Writer) => {
  if (done[writer] || read[writer] !== null) return;
  read[writer] = mark;
};

export const finishWrite = (writer: Writer) => {
  if (read[writer] === null) return;
  mark = changed(mark, writer);
  read[writer] = null;
  done[writer] = true;
};

export const readFeedback = (agent: Agent) => {
  const acked = agent === "claude" ? mark.claudeAcked : mark.codexAcked;
  if (mark.resolved || acked || mark.feedbackSeq <= cursor[agent]) return;
  cursor[agent] = mark.feedbackSeq;
  deliveries[agent] += 1;
};

export const everyReplyIsKept = () => (!done.claude || mark.claudeAcked) && (!done.codex || mark.codexAcked);

export const resolvedMarkStaysResolved = () => !done.resolver || mark.resolved;

export const everyEditIsKept = () => !done.editor || mark.edited;

/** Once when the mark is left, and once more after a human edits it. */
export const feedbackArrivesOnce = () => {
  const allowed = mark.edited ? 2 : 1;
  return deliveries.claude <= allowed && deliveries.codex <= allowed;
};
