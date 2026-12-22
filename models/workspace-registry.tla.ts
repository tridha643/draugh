// why: the store holds the stored registry while it applies a change, so a change is one step. Not checked: renames, settles, deletes and the palette, which are saved the same way.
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
