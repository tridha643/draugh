/**
 * Models listing the workspace while a board is being deleted (`src/control/workspace.ts`,
 * `src/adapters/kyber/workspace.ts`). `view` and `feed` copy the board list without the lock and read each
 * board later, so they are two steps. A delete removes the board from the list first, so a board that can't be read
 * is left out if the list no longer has it.
 *
 * Left out: projects, which drop their boards the same way, and other boards.
 */
let isListed = true;
let isViewing = false;
let isDropped = false;
let hasViewFailed = false;

export const deleteBoard = () => {
  isListed = false;
};

export const dropBoard = () => {
  if (!isListed) isDropped = true;
};

export const startView = () => {
  if (!isListed || isViewing) return;
  isViewing = true;
};

export const finishView = () => {
  if (!isViewing) return;
  if (isDropped && isListed) hasViewFailed = true;
  isViewing = false;
};

export const workspaceViewSurvivesADelete = () => !hasViewFailed;
