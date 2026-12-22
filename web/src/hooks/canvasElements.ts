export function queryCardEl(world: HTMLElement | null, id: string): HTMLElement | null {
  return world?.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryInkEl(world: HTMLElement | null, id: string): SVGElement | null {
  return world?.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryNoteEl(world: HTMLElement | null, id: string): HTMLElement | null {
  return world?.querySelector<HTMLElement>(`.mark-note[data-mark-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryLeaderEl(world: HTMLElement | null, id: string): SVGPathElement | null {
  return world?.querySelector<SVGPathElement>(`path[data-leader-mark="${CSS.escape(id)}"]`) ?? null;
}

export function queryFrameEl(world: HTMLElement | null, id: string): HTMLElement | null {
  return world?.querySelector<HTMLElement>(`.canvas-frame[data-frame-id="${CSS.escape(id)}"]`) ?? null;
}

export function queryEdgeGroupEl(world: HTMLElement | null, id: string): SVGGElement | null {
  return world?.querySelector<SVGGElement>(`g[data-edge-id="${CSS.escape(id)}"]`) ?? null;
}

export function inkElementsOf(world: HTMLElement | null, ids: Iterable<string>): SVGElement[] {
  const elements: SVGElement[] = [];
  for (const id of ids) {
    const element = world?.querySelector<SVGElement>(`[data-ink-id="${CSS.escape(id)}"]`);
    if (element) elements.push(element);
  }
  return elements;
}
