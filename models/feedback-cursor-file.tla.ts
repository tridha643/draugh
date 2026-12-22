// why: each process reads the cursors only at startup, and a save raises one agent's row in one SQL statement. Not checked: `cursors.json`, a crash before a background save and the 256-instance cap.
type Cursors = { codex: 0 | 1 | 2; local: 0 | 1 | 2 };

let saved: Cursors = { codex: 0, local: 0 };
let server: Cursors = { codex: 0, local: 0 };
let cli: Cursors | null = null;
let delivered: Cursors = { codex: 0, local: 0 };

const raise = (agent: "codex" | "local", seq: 0 | 1 | 2) => {
  if (seq > saved[agent]) saved[agent] = seq;
};

const next = (seq: 0 | 1 | 2): 1 | 2 => (seq === 0 ? 1 : 2);

export const startCli = () => {
  if (cli !== null) return;
  cli = { ...saved };
};

export const stopCli = () => {
  cli = null;
};

export const serverDelivers = () => {
  if (server.codex === 2) return;
  server = { ...server, codex: next(server.codex) };
  delivered = { ...delivered, codex: server.codex };
  raise("codex", server.codex);
};

export const cliDelivers = () => {
  if (cli === null || cli.local === 2) return;
  cli = { ...cli, local: next(cli.local) };
  delivered = { ...delivered, local: cli.local };
  raise("local", cli.local);
};

export const restartServer = () => {
  server = { ...saved };
};

export const savedCursorsKeepUp = () => saved.codex >= delivered.codex && saved.local >= delivered.local;
