/**
 * Models two Draugh processes on one database, such as `draugh serve` and a stdio `draugh mcp`, each creating a board
 * (`src/control/workspace.ts`). Each process keeps a copy of the registry from its startup or its own last change.
 *
 * A change takes one step, because the store's `update` (`src/adapters/kyber/workspace.ts`) holds the stored registry
 * while it applies the change to it. Starting from the process's own copy instead drops the other process's board.
 *
 * Left out: renames, settles, deletes and the palette, which are saved the same way. A process still lists boards from
 * its copy, so another process's board shows up there only after its next change or restart.
 */
type Process = "server" | "stdio";

let stored: Process[] = [];
let copies: { server: Process[] | null; stdio: Process[] | null } = { server: null, stdio: null };
let created: Process[] = [];

export const start = (process: Process) => {
  if (copies[process] !== null) return;
  copies = { ...copies, [process]: [...stored] };
};

export const stop = (process: Process) => {
  if (copies[process] === null) return;
  copies = { ...copies, [process]: null };
};

export const createBoard = (process: Process) => {
  if (copies[process] === null || created.includes(process)) return;
  stored = [...stored, process];
  copies = { ...copies, [process]: [...stored] };
  created = [...created, process];
};

export const createdBoardsStayListed = () => created.every((board) => stored.includes(board));

export const aProcessListsItsOwnBoards = () =>
  created.every((process) => copies[process] === null || copies[process].includes(process));
