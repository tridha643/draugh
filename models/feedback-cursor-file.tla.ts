// why: a claim is one SQL upsert that returns the agent's old cursor, but the marks were read before it, so taking feedback is two steps. Not checked: `cursors.json`, mark edits, replies, two claims at once in one process, a crash after a claim and the 256-instance cap.
type Runtime = "server" | "cli";
type Agent = "codex" | "local";
type Seq = 0 | 1 | 2;
type Cursors = Record<Agent, Seq>;

let lastMark: Seq = 0;
let saved: Cursors = { codex: 0, local: 0 };
let memory: Record<Runtime, Cursors> = { server: { codex: 0, local: 0 }, cli: { codex: 0, local: 0 } };
let read: Record<Runtime, { agent: Agent; through: Seq } | null> = { server: null, cli: null };
let heard: Record<Agent, { first: number; second: number }> = {
  codex: { first: 0, second: 0 },
  local: { first: 0, second: 0 },
};

export const humanDraws = () => {
  if (lastMark === 2) return;
  lastMark = lastMark === 0 ? 1 : 2;
};

export const readMarks = (runtime: Runtime, agent: Agent) => {
  if (lastMark === 0 || read[runtime] !== null) return;
  read[runtime] = { agent, through: lastMark };
};

export const claimMarks = (runtime: Runtime) => {
  const found = read[runtime];
  if (found === null) return;
  read[runtime] = null;
  const { agent, through } = found;
  const local = memory[runtime][agent];
  if (through <= local) return;
  const previous = saved[agent] < through ? saved[agent] : through;
  if (saved[agent] < through) saved[agent] = through;
  memory[runtime] = { ...memory[runtime], [agent]: through };
  const after = Math.max(local, previous);
  heard[agent] = {
    first: heard[agent].first + (after < 1 ? 1 : 0),
    second: heard[agent].second + (after < 2 && through === 2 ? 1 : 0),
  };
};

export const restart = (runtime: Runtime) => {
  memory[runtime] = { codex: 0, local: 0 };
  read[runtime] = null;
};

const isHeardOnce = (agent: Agent) =>
  heard[agent].first === (saved[agent] >= 1 ? 1 : 0) && heard[agent].second === (saved[agent] === 2 ? 1 : 0);

export const eachMarkUpToCursorIsHeardOnce = () => isHeardOnce("codex") && isHeardOnce("local");

export const savedCursorsKeepUp = () =>
  saved.codex >= Math.max(memory.server.codex, memory.cli.codex) &&
  saved.local >= Math.max(memory.server.local, memory.cli.local);
