import { describe, expect, it } from "vitest";
import { boardCommands, type CommandAction, type CommandContext, commandScore, filterCommands, stepIndex } from "./commands";

const cmd = (title: string, keywords?: string) => ({ title, ...(keywords ? { keywords } : {}) });
const titles = (items: readonly { readonly title: string }[]): string[] => items.map((c) => c.title);

const COMMANDS = [
  cmd("Fit board", "zoom view all"),
  cmd("Activity", "history snapshots"),
  cmd("Agent timeline", "trace steps"),
  cmd("Activity feed", "workspace boards"),
  cmd("Keyboard shortcuts", "help keys"),
  cmd("Retry flow", "card md"),
  cmd("Auth retry budget", "card html"),
  cmd("Main", "board Default"),
  cmd("Night Indigo", "palette theme dark"),
  cmd("Light", "palette theme"),
];

describe("filterCommands", () => {
  it("keeps everything, in order, for an empty or blank query", () => {
    expect(filterCommands(COMMANDS, "")).toEqual(COMMANDS);
    expect(filterCommands(COMMANDS, "   ")).toEqual(COMMANDS);
    expect(filterCommands(COMMANDS, "")).not.toBe(COMMANDS);
  });

  it("ranks a prefix above a later word start, and both above a mid-word substring", () => {
    expect(titles(filterCommands(COMMANDS, "retry"))).toEqual(["Retry flow", "Auth retry budget"]);
    expect(titles(filterCommands([cmd("Sunlight"), cmd("Night light"), cmd("Light")], "light"))).toEqual(["Light", "Night light", "Sunlight"]);
  });

  it("puts the exact title first", () => {
    expect(titles(filterCommands([cmd("Activity feed"), cmd("Activity")], "activity"))).toEqual(["Activity", "Activity feed"]);
  });

  it("matches case-insensitively and ignores extra spaces", () => {
    expect(titles(filterCommands(COMMANDS, "  NIGHT  "))).toEqual(["Night Indigo"]);
  });

  it("falls back to a scattered subsequence, tighter runs first", () => {
    expect(titles(filterCommands(COMMANDS, "ftb"))).toEqual(["Fit board"]);
    expect(titles(filterCommands([cmd("Tidy the whole tree"), cmd("Tidy tree")], "tdytr"))).toEqual(["Tidy tree", "Tidy the whole tree"]);
  });

  it("finds a command by its keywords, below every title match", () => {
    expect(titles(filterCommands(COMMANDS, "palette"))).toEqual(["Night Indigo", "Light"]);
    expect(titles(filterCommands(COMMANDS, "history"))).toEqual(["Activity"]);
    expect(titles(filterCommands([cmd("Agent timeline", "board trace"), cmd("Board notes")], "board"))).toEqual(["Board notes", "Agent timeline"]);
  });

  it("needs every word of the query to match somewhere", () => {
    expect(titles(filterCommands(COMMANDS, "night palette"))).toEqual(["Night Indigo"]);
    expect(titles(filterCommands(COMMANDS, "retry html"))).toEqual(["Auth retry budget"]);
    expect(filterCommands(COMMANDS, "night zebra")).toEqual([]);
  });

  it("keeps the given order between equally good matches", () => {
    expect(titles(filterCommands([cmd("Card B"), cmd("Card A"), cmd("Card C")], "card"))).toEqual(["Card B", "Card A", "Card C"]);
  });

  it("returns nothing when no command matches", () => {
    expect(filterCommands(COMMANDS, "zzzz")).toEqual([]);
  });
});

describe("commandScore", () => {
  it("orders the match kinds: exact, prefix, word start, substring, subsequence, keyword", () => {
    const scores = [
      commandScore("fit", cmd("Fit")),
      commandScore("fit", cmd("Fit board")),
      commandScore("board", cmd("Fit board")),
      commandScore("oar", cmd("Fit board")),
      commandScore("ftb", cmd("Fit board")),
      commandScore("zoom", cmd("Fit board", "zoom view")),
    ];
    expect(scores.every((s) => s !== null)).toBe(true);
    expect(scores).toEqual(scores.toSorted((a, b) => Number(a) - Number(b)));
    expect(new Set(scores).size).toBe(scores.length);
    expect(commandScore("x", cmd("Fit board", "zoom view"))).toBeNull();
  });

  it("treats punctuation as a word boundary", () => {
    expect(commandScore("flow", cmd("retry-flow"))).toBe(commandScore("flow", cmd("retry flow")));
    expect(commandScore("flow", cmd("retry-flow"))).toBeLessThan(Number(commandScore("low", cmd("retry-flow"))));
  });
});

describe("stepIndex", () => {
  it("moves through the list and wraps at both ends", () => {
    expect(stepIndex(0, 1, 3)).toBe(1);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(1, -1, 3)).toBe(0);
    expect(stepIndex(5, 0, 0)).toBe(0);
  });
});

describe("boardCommands", () => {
  const context = (over: Partial<CommandContext> = {}): { readonly ctx: CommandContext; readonly ran: CommandAction[] } => {
    const ran: CommandAction[] = [];
    const ctx: CommandContext = {
      readonly: false,
      mod: "⌘",
      cards: [
        { id: "c1", title: "Retry flow", kind: "html" },
        { id: "c2", title: "", kind: "md" },
      ],
      boards: [
        { id: "main", name: "Main", project: "Default" },
        { id: "spec", name: "Auth spec", project: "Platform" },
      ],
      boardId: "main",
      palettes: [
        { id: "light", label: "Light" },
        { id: "night", label: "Night Indigo" },
      ],
      palette: "night",
      run: (action) => ran.push(action),
      ...over,
    };
    return { ctx, ran };
  };
  const ids = (ctx: CommandContext): string[] => boardCommands(ctx).map((c) => c.id);

  it("lists actions, then cards, boards and palettes", () => {
    const groups = boardCommands(context().ctx).map((c) => c.group);
    expect(groups.filter((g, i) => g !== groups[i - 1])).toEqual(["Actions", "Cards", "Boards", "Palette"]);
  });

  it("offers the canvas actions the switcher promises", () => {
    expect(ids(context().ctx)).toEqual(expect.arrayContaining(["action:fit", "action:activity", "action:timeline", "action:feed", "action:shortcuts", "action:search"]));
  });

  it("runs the action a command stands for", () => {
    const { ctx, ran } = context();
    const run = (id: string): void => boardCommands(ctx).find((c) => c.id === id)?.run();
    run("action:fit");
    run("card:c1");
    run("board:spec");
    run("palette:light");
    expect(ran).toEqual([{ kind: "fit" }, { kind: "card", id: "c1" }, { kind: "board", id: "spec" }, { kind: "palette", id: "light" }]);
  });

  it("finds Fit selection by zoom and shows the platform shortcut", () => {
    const { ctx, ran } = context();
    const [fit] = filterCommands(boardCommands(ctx), "zoom selection");
    expect(fit).toMatchObject({ title: "Fit selection", hint: "⇧2" });
    expect(filterCommands(boardCommands({ ...ctx, mod: "Ctrl" }), "fit selection")[0]?.hint).toBe("Shift+2");
    fit?.run();
    expect(ran).toEqual([{ kind: "fit-selection" }]);
  });

  it("finds a card by its title, kind, or id, and a board by its project", () => {
    const commands = boardCommands(context().ctx);
    expect(filterCommands(commands, "retry")[0]?.id).toBe("card:c1");
    expect(filterCommands(commands, "c2").map((c) => c.id)).toContain("card:c2");
    expect(filterCommands(commands, "platform")[0]?.id).toBe("board:spec");
  });

  it("names an untitled card by its id", () => {
    expect(boardCommands(context().ctx).find((c) => c.id === "card:c2")?.title).toBe("c2");
  });

  it("puts only the active card’s direct links first, once each, and lets viewers jump by relation and kind", () => {
    const { ctx, ran } = context({
      readonly: true,
      activeCardId: "fix",
      cards: [
        { id: "root", title: "Release", kind: "md", parentId: null },
        { id: "fix", title: "Adjust retries", kind: "diff", parentId: "root" },
        { id: "run", title: "Checks", kind: "terminal", parentId: "fix" },
        { id: "data", title: "Payload", kind: "json", parentId: "run" },
        { id: "api", title: "Interface", kind: "code", parentId: "fix" },
        { id: "plan", title: "Rollout", kind: "md", parentId: "root" },
      ],
    });
    const commands = boardCommands(ctx);
    expect(commands.slice(0, 4).map(({ group, hint }) => [group, hint])).toEqual([
      ["Linked cards", "Parent · md"],
      ["Linked cards", "Child · terminal"],
      ["Linked cards", "Child · code"],
      ["Actions", "⇧1"],
    ]);
    expect(commands.filter((c) => c.group === "Cards").map((c) => c.id)).toEqual(["card:fix", "card:data", "card:plan"]);
    filterCommands(commands, "parent")[0]?.run();
    filterCommands(commands, "child code")[0]?.run();
    expect(ran).toEqual([{ kind: "card", id: "root" }, { kind: "card", id: "api" }]);
    expect(ids({ ...ctx, activeCardId: null })[0]).toBe("action:fit");
  });

  it("marks the open board and the palette in effect", () => {
    const current = boardCommands(context().ctx).filter((c) => c.current).map((c) => c.id);
    expect(current).toEqual(["board:main", "palette:night"]);
  });

  it("gives a read-only viewer only the commands that look around", () => {
    const got = ids(context({ readonly: true }).ctx);
    expect(got).toEqual(["action:fit", "action:fit-selection", "action:zoom-reset", "action:search", "action:shortcuts", "card:c1", "card:c2", "palette:light", "palette:night"]);
  });

  it("drops board switching, the feed and the sidebar when there is no workspace", () => {
    const got = ids(context({ boards: null }).ctx);
    expect(got.filter((id) => id.startsWith("board:") || id === "action:feed" || id === "action:sidebar")).toEqual([]);
    expect(got).toContain("action:activity");
  });

  it("lists Excalidraw frames in their own group and runs frame jumps for both editors and read-only viewers", () => {
    const { ctx, ran } = context({
      frames: [
        { id: "fr-1", name: "01 · Request flow" },
        { id: "fr-2", name: "" },
      ],
    });
    const commands = boardCommands(ctx);
    const groups = commands.map((c) => c.group);
    expect(groups.filter((g, i) => g !== groups[i - 1])).toEqual(["Actions", "Cards", "Frames", "Boards", "Palette"]);
    expect(commands.find((c) => c.id === "frame:fr-2")?.title).toBe("fr-2");
    expect(filterCommands(commands, "excalidraw").map((c) => c.id)).toEqual(["frame:fr-1", "frame:fr-2"]);
    commands.find((c) => c.id === "frame:fr-1")?.run();
    expect(ran).toEqual([{ kind: "frame", id: "fr-1" }]);

    const roIds = ids(context({ readonly: true, frames: [{ id: "fr-1", name: "01 · Request flow" }] }).ctx);
    expect(roIds).toContain("frame:fr-1");
  });
});
