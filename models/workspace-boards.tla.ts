// why: `view` and `feed` copy the Board list without the lock and read each Board later, so they are two steps. Not checked: projects, other Boards, and that the code drops a Board before it unlists it, which can fail a view.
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
