/**
 * Models two Draugh processes on one database, such as `draugh serve` and a stdio `draugh mcp`, each creating a board
 * (`src/control/workspace.ts`). Each process reads the registry once at startup, then every change replaces the stored
 * registry with its own copy plus the change. A lock makes that one step inside a process, but not across processes.
 *
 * `src/adapters/kyber/store.ts` documents independent CLI and server processes, and locks board rows for them.
 * Left out: renames, settles, deletes and the palette, which are saved the same way.
 */
type Process = "server" | "stdio";

let stored: Process[] = [];
let copies: { server: Process[] | null; stdio: Process[] | null } = { server: null, stdio: null };
let created: Process[] = [];

export const start = (process: Process) => {
  if (copies[process] !== null) return;
  copies = { ...copies, [process]: stored };
};

export const stop = (process: Process) => {
  if (copies[process] === null) return;
  copies = { ...copies, [process]: null };
};

export const createBoard = (process: Process) => {
  const copy = copies[process];
  if (copy === null || created.includes(process)) return;
  const next = [...copy, process];
  stored = next;
  copies = { ...copies, [process]: next };
  created = [...created, process];
};

export const createdBoardsStayListed = () => created.every((board) => stored.includes(board));
