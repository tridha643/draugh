import { parseCardId } from "../../domain/board-ids.ts";
import { newBoardId, newProjectId, parseBoardId } from "../../domain/workspace.ts";

const taken = (items: ReadonlyArray<{ readonly id: string }>) => new Set(items.map(({ id }) => id));

export const isBoardId = (id: string): boolean => parseBoardId(id) !== null;

export const isNewCardId = (id: string): boolean => parseCardId(id) === id;

export const workerForkId = (sourceId: string, suffix: string): string =>
  `${sourceId.slice(0, 50).toLowerCase().replaceAll(".", "-")}-${suffix}`;

export const workerProjectId = (name: string, projects: ReadonlyArray<{ readonly id: string }>) =>
  newProjectId(name, taken(projects));

export const workerBoardId = (name: string, boards: ReadonlyArray<{ readonly id: string }>) =>
  newBoardId(name, taken(boards));
