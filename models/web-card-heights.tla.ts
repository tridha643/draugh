/**
 * Models switching between two Boards that both hold a card with the same id (`contentHeights` in
 * `web/src/primitives/liveCardFrames.ts`, `ArtifactCard` in `web/src/primitives/ArtifactCard.tsx`, `applyAutoFitHeight`
 * in `web/src/useBoardState.ts`). The page keeps the last measured content height per Board and card id. Mounting a card
 * fits it to the kept height at once. Its iframe measures the real height later, or not until the card nears the
 * viewport. A fitted height is saved to the server after a delay.
 * Switching Boards sends owed heights first, so a switch and its save are one step.
 *
 * Left out: revisions, obstacles, width changes, and hand-sized cards. A height is named after the Board it fits.
 */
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
