import { keyLabel } from "./shortcuts";

/** Quick Switcher sections, in the order an empty query lists them. */
export type CommandGroup = "Linked cards" | "Actions" | "Cards" | "Frames" | "Boards" | "Palette";

export interface Command {
  readonly id: string;
  readonly group: CommandGroup;
  readonly title: string;
  /** Extra words the query may match that the title does not carry (a card's kind, a board's project). */
  readonly keywords?: string;
  /** Shown at the row's trailing edge: a shortcut for an action, a detail for a card or board. */
  readonly hint?: string;
  /** Marks the row that is already in effect (the open board, the current palette). */
  readonly current?: boolean;
  readonly run: () => void;
}

const WORD_START = /[^\p{L}\p{N}]/u;

/**
 * How well `token` matches `text` (both lowercase); lower is better, null is no match. A whole match beats a
 * prefix, a prefix beats a word start, a word start beats any substring, and a scattered subsequence ranks last,
 * tighter runs first.
 */
function tokenScore(token: string, text: string): number | null {
  if (text === token) return 0;
  const at = text.indexOf(token);
  if (at === 0) return 1;
  if (at > 0) {
    for (let i = at; i !== -1; i = text.indexOf(token, i + 1)) if (WORD_START.test(text.charAt(i - 1))) return 2;
    return 3;
  }
  let from = 0;
  let first = -1;
  for (const ch of token) {
    const hit = text.indexOf(ch, from);
    if (hit === -1) return null;
    if (first === -1) first = hit;
    from = hit + 1;
  }
  return 4 + Math.min(0.99, (from - first - token.length) / 100);
}

/** A match in the keywords ranks below any match in the title. */
const KEYWORD_PENALTY = 10;

/** Score of a whole query against one command: every space-separated word must match its title or keywords. */
export function commandScore(query: string, command: Pick<Command, "title" | "keywords">): number | null {
  const title = command.title.toLowerCase();
  const keywords = command.keywords?.toLowerCase() ?? "";
  let total = 0;
  for (const token of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const inTitle = tokenScore(token, title);
    const inKeywords = keywords ? tokenScore(token, keywords) : null;
    const best = inTitle ?? (inKeywords === null ? null : inKeywords + KEYWORD_PENALTY);
    if (best === null) return null;
    total += best;
  }
  return total;
}

/** The commands a query matches, best first; ties keep the given order, and an empty query keeps everything. */
export function filterCommands<T extends Pick<Command, "title" | "keywords">>(commands: readonly T[], query: string): T[] {
  if (query.trim() === "") return [...commands];
  return commands
    .flatMap((command, order) => {
      const score = commandScore(query, command);
      return score === null ? [] : [{ command, score, order }];
    })
    .toSorted((a, b) => a.score - b.score || a.order - b.order)
    .map((m) => m.command);
}

/** The row `step` away from `index` in a list of `count`, wrapping at both ends; 0 for an empty list. */
export function stepIndex(index: number, step: number, count: number): number {
  return count === 0 ? 0 : (((index + step) % count) + count) % count;
}

/** What a command does when run; the board turns it into the real action. */
export type CommandAction =
  | { readonly kind: "fit" | "zoom-reset" | "search" | "shortcuts" | "activity" | "timeline" | "tidy" | "feed" | "sidebar" }
  | { readonly kind: "card" | "frame" | "board" | "palette"; readonly id: string };

export interface CommandContext {
  /** Read-only viewers get the commands that only look around: no drawers, no tidy, no workspace. */
  readonly readonly: boolean;
  /** `⌘` or `Ctrl`, for the shortcut hints. */
  readonly mod: string;
  readonly activeCardId?: string | null;
  readonly cards: readonly { readonly id: string; readonly title: string; readonly kind: string; readonly parentId?: string | null }[];
  /** Excalidraw canvas layer frames to jump to, in reading order. */
  readonly frames?: readonly { readonly id: string; readonly name: string }[];
  /** Every board in the sidebar, or null when there is no workspace to switch within. */
  readonly boards: readonly { readonly id: string; readonly name: string; readonly project: string }[] | null;
  readonly boardId: string;
  readonly palettes: readonly { readonly id: string; readonly label: string }[];
  readonly palette: string;
  readonly run: (action: CommandAction) => void;
}

/** Everything the Quick Switcher offers on a board, in the order an empty query lists it. */
export function boardCommands(ctx: CommandContext): Command[] {
  const action = (kind: Exclude<CommandAction["kind"], "card" | "frame" | "board" | "palette">, title: string, keywords: string, hint?: string): Command => ({
    id: `action:${kind}`,
    group: "Actions",
    title,
    keywords,
    hint,
    run: () => ctx.run({ kind }),
  });
  const apple = ctx.mod === "⌘";
  const editing = !ctx.readonly;
  const workspace = editing && ctx.boards !== null;
  const active = ctx.cards.find((c) => c.id === ctx.activeCardId);
  const linked: Command[] = [];
  const cards: Command[] = [];
  for (const card of ctx.cards) {
    const relation = active && (card.id === active.parentId ? "Parent" : card.parentId === active.id ? "Child" : null);
    const hint = relation ? `${relation} · ${card.kind}` : card.kind;
    (relation ? linked : cards).push({
      id: `card:${card.id}`,
      group: relation ? "Linked cards" : "Cards",
      title: card.title || card.id,
      keywords: `${hint} ${card.id}`,
      hint,
      run: () => ctx.run({ kind: "card", id: card.id }),
    });
  }
  return [
    ...linked,
    action("fit", "Zoom to fit", "fit all overview", keyLabel("⇧1", apple)),
    action("zoom-reset", "Zoom to 100%", "reset actual size", keyLabel("⌘0", apple)),
    action("search", "Find a card", "search filter", "/"),
    action("shortcuts", "Keyboard shortcuts", "help keys cheatsheet", "?"),
    ...(editing
      ? [
          action("activity", "Activity", "history snapshots restore", keyLabel("⌘⇧H", apple)),
          action("timeline", "Agent timeline", "trace runs"),
          action("tidy", "Tidy tree", "layout arrange", keyLabel("⇧L", apple)),
        ]
      : []),
    ...(workspace ? [action("feed", "Recent across boards", "activity feed inbox unread updates"), action("sidebar", "Show or hide the sidebar", "boards projects", keyLabel("⌘B", apple))] : []),
    ...cards,
    ...(ctx.frames ?? []).map(
      (f): Command => ({ id: `frame:${f.id}`, group: "Frames", title: f.name || f.id, keywords: `frame excalidraw layer ${f.id}`, hint: "frame", run: () => ctx.run({ kind: "frame", id: f.id }) }),
    ),
    ...(workspace ? (ctx.boards ?? []) : []).map(
      (b): Command => ({ id: `board:${b.id}`, group: "Boards", title: b.name, keywords: b.project, hint: b.project, current: b.id === ctx.boardId, run: () => ctx.run({ kind: "board", id: b.id }) }),
    ),
    ...ctx.palettes.map(
      (p): Command => ({ id: `palette:${p.id}`, group: "Palette", title: `${p.label} palette`, keywords: "theme color", current: p.id === ctx.palette, run: () => ctx.run({ kind: "palette", id: p.id }) }),
    ),
  ];
}
