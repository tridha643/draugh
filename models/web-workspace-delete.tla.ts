// why: each request waits on the network, and another Board's event can start a read at any time. Not checked: a page restored after `pagehide` sent the delete, where Undo cannot keep the Board, projects, several Boards, refused deletes and failed reads.
let server: "kept" | "gone" = "kept";
let listed = true;
let hidden = false;
let toast: "none" | "open" | "undone" = "none";
let run: "waiting" | "deleting" | "reading" | "done" = "waiting";
let runRead: { sawBoard: boolean; replaced: boolean } | null = null;
let eventRead: { sawBoard: boolean; replaced: boolean } | null = null;
let events: 0 | 1 = 0;

export const humanDeletes = () => {
  if (toast !== "none") return;
  toast = "open";
  hidden = true;
};

export const humanUndoes = () => {
  if (toast !== "open" || run !== "waiting") return;
  toast = "undone";
  hidden = false;
};

export const toastExpires = () => {
  if (toast !== "open" || run !== "waiting") return;
  run = "deleting";
};

export const deleteLands = () => {
  if (run !== "deleting") return;
  server = "gone";
  listed = false;
  run = "reading";
  if (eventRead !== null) eventRead = { ...eventRead, replaced: true };
  runRead = { sawBoard: false, replaced: false };
};

export const runReadLands = () => {
  if (runRead === null) return;
  if (!runRead.replaced) listed = runRead.sawBoard;
  runRead = null;
  run = "done";
  hidden = false;
};

export const otherEventReads = () => {
  if (events === 1) return;
  events = 1;
  if (runRead !== null) runRead = { ...runRead, replaced: true };
  eventRead = { sawBoard: server === "kept", replaced: false };
};

export const eventReadLands = () => {
  if (eventRead === null) return;
  if (!eventRead.replaced) listed = eventRead.sawBoard;
  eventRead = null;
};

export const undoneBoardIsKept = () => toast !== "undone" || (server === "kept" && !hidden);

export const deletedBoardStaysHidden = () => server === "kept" || hidden || !listed;
