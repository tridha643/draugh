// why: `resolveMark` and `updateMark` check the mark before their transaction, so a write is two steps. Reading feedback and moving the shared cursor are separate database calls, so taking marks is two steps too. Not checked: agent notes, several marks, repeat acks, deleted targets and restores.
type Agent = "claude" | "codex";
type Writer = Agent | "resolver" | "editor";
type Reader = Agent | "claudeCli";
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
let isChecked: Record<Writer, boolean> = { claude: false, codex: false, resolver: false, editor: false };
let done: Record<Writer, boolean> = { claude: false, codex: false, resolver: false, editor: false };
let seen: Record<Reader, number> = { claude: 0, claudeCli: 0, codex: 0 };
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
  if (done[writer] || isChecked[writer]) return;
  isChecked[writer] = true;
};

export const finishWrite = (writer: Writer) => {
  if (!isChecked[writer]) return;
  mark = changed(mark, writer);
  isChecked[writer] = false;
  done[writer] = true;
};

const agentOf = (reader: Reader): Agent => (reader === "codex" ? "codex" : "claude");

export const readFeedback = (reader: Reader) => {
  const acked = agentOf(reader) === "claude" ? mark.claudeAcked : mark.codexAcked;
  if (seen[reader] !== 0 || mark.resolved || acked) return;
  seen[reader] = mark.feedbackSeq;
};

export const claimFeedback = (reader: Reader) => {
  const through = seen[reader];
  const agent = agentOf(reader);
  if (through === 0) return;
  seen[reader] = 0;
  if (through <= cursor[agent]) return;
  cursor[agent] = through;
  deliveries[agent] += 1;
};

export const everyReplyIsKept = () => (!done.claude || mark.claudeAcked) && (!done.codex || mark.codexAcked);

export const resolvedMarkStaysResolved = () => !done.resolver || mark.resolved;

export const everyEditIsKept = () => !done.editor || mark.edited;

export const feedbackArrivesOnce = () => {
  const allowed = mark.edited ? 2 : 1;
  return deliveries.claude <= allowed && deliveries.codex <= allowed;
};
