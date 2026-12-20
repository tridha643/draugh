/**
 * Models `cursors.json` in `src/adapters/events/bus.ts` shared by the server and a direct CLI or in-process `draugh mcp`
 * on the same `DESK_BOARD_DIR`. Each process reads the file once at startup, and every save replaces the whole file.
 * `writeAtomicFile` renames a finished file into place, so a save is one step.
 *
 * Left out: write coalescing (see `cursor-writer.tla.ts`) and the 256-instance cap.
 */
type Cursors = { codex: 0 | 1 | 2; local: 0 | 1 | 2 };

let file: Cursors = { codex: 0, local: 0 };
let server: Cursors = { codex: 0, local: 0 };
let cli: Cursors | null = null;
/** Highest seq each agent has been handed. */
let delivered: Cursors = { codex: 0, local: 0 };

const next = (seq: 0 | 1 | 2): 1 | 2 => (seq === 0 ? 1 : 2);

export const startCli = () => {
  if (cli !== null) return;
  cli = file;
};

export const stopCli = () => {
  cli = null;
};

export const serverDelivers = () => {
  if (server.codex === 2) return;
  server = { ...server, codex: next(server.codex) };
  delivered = { ...delivered, codex: server.codex };
  file = server;
};

export const cliDelivers = () => {
  if (cli === null || cli.local === 2) return;
  cli = { ...cli, local: next(cli.local) };
  delivered = { ...delivered, local: cli.local };
  file = cli;
};

export const restartServer = () => {
  server = file;
};

/** A saved cursor behind what was delivered sends those marks again after a restart. */
export const savedCursorsKeepUp = () => file.codex >= delivered.codex && file.local >= delivered.local;
