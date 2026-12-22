// why: switching Boards sends owed heights first, so a switch and its save are one step. Not checked: revisions, obstacles, width changes and hand-sized cards.
type BoardId = "left" | "right";

let open: BoardId = "left";
let kept: { left: BoardId | null; right: BoardId | null } = { left: null, right: null };
let owed: BoardId | null = null;
let saved: { left: BoardId | null; right: BoardId | null } = { left: null, right: null };
let switches: 0 | 1 | 2 = 0;

export const iframeMeasures = () => {
  if (kept[open] === open) return;
  kept = open === "left" ? { ...kept, left: open } : { ...kept, right: open };
  owed = open;
};

export const heightIsSaved = () => {
  if (owed === null) return;
  saved = open === "left" ? { ...saved, left: owed } : { ...saved, right: owed };
  owed = null;
};

export const humanSwitchesBoard = () => {
  if (switches === 2) return;
  switches = switches === 0 ? 1 : 2;
  heightIsSaved();
  open = open === "left" ? "right" : "left";
  owed = kept[open];
};

export const savedHeightFitsItsOwnBoard = () =>
  (saved.left === null || saved.left === "left") && (saved.right === null || saved.right === "right");
