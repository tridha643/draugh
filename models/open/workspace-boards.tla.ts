/**
 * Models listing the workspace while a board is being deleted (`src/control/workspace.ts`,
 * `src/adapters/kyber/workspace.ts`). `view` copies the board list without the lock and opens each board later, so it
 * is two steps. A delete removes the board from the list first.
 *
 * Left out: projects, which drop their boards the same way, and other boards.
 */
let isListed = true;
let isViewing = false;
let hasViewFailed = false;

export const deleteBoard = () => {
  isListed = false;
};

export const startView = () => {
  if (!isListed || isViewing) return;
  isViewing = true;
};

export const finishView = () => {
  if (!isViewing) return;
  if (!isListed) hasViewFailed = true;
  isViewing = false;
};

export const workspaceViewSurvivesADelete = () => !hasViewFailed;
