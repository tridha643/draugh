export interface SelectionSnapshot {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly notes: ReadonlySet<string>;
  readonly frame: string | null;
  readonly edge: string | null;
}

export interface SelectAllSnapshot {
  readonly cards: ReadonlySet<string>;
  readonly ink: ReadonlySet<string>;
  readonly notes: ReadonlySet<string>;
}

export interface SelectionPicks {
  readonly selection: ReadonlySet<string>;
  readonly inkSelection: ReadonlySet<string>;
  readonly selectedNotes: ReadonlySet<string>;
  readonly selectedFrame: string | null;
  readonly selectedEdge: string | null;
  readonly engaged: string | null;
  readonly editingNote: string | null;
}

export function sameSet(first: ReadonlySet<string>, second: ReadonlySet<string>): boolean {
  if (first.size !== second.size) return false;
  for (const item of first) {
    if (!second.has(item)) return false;
  }
  return true;
}
