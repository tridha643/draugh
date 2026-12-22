import { DEFAULT_PROJECT_SLUG } from "../../../src/domain/identifiers";
import type { ProjectGroup } from "../engine/workspace";

export function orderProjectGroups(groups: readonly ProjectGroup[]): readonly ProjectGroup[] {
  const hasNonDefaultActive = groups.some((g) => g.project.id !== DEFAULT_PROJECT_SLUG && g.active.length > 0);
  if (!hasNonDefaultActive) return groups;
  const primary: ProjectGroup[] = [];
  const trailing: ProjectGroup[] = [];
  for (const g of groups) {
    if (g.project.id === DEFAULT_PROJECT_SLUG && g.active.length === 0) trailing.push(g);
    else primary.push(g);
  }
  return [...primary, ...trailing];
}

export function matchesBoardQuery(query: string, boardName: string, projectName: string): boolean {
  return boardName.toLowerCase().includes(query) || projectName.toLowerCase().includes(query);
}
