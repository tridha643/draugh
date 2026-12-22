import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import draughExtension, { type PiTool } from "../extensions/draugh.js";
import { CHANNEL_INSTRUCTIONS } from "../src/adapters/mcp/channel.ts";
import { TOOL_LIST } from "../src/adapters/mcp/server.ts";
import { SERVER_INSTRUCTIONS } from "../src/adapters/mcp/tools.ts";
import { AGENT_SETUP_MARKDOWN, DESIGN_GUIDE_MARKDOWN, LLMS_TXT_CONTENT } from "../src/domain/api.ts";
import { EDGE_STYLES } from "../src/domain/board.ts";
import { CARD_KINDS, PALETTES } from "../src/domain/board-values.ts";

const root = resolve(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(resolve(root, path), "utf8");

const SKILL = "skills/draugh/SKILL.md";
const PLUGIN_SKILL = "plugin/skills/draugh/SKILL.md";
const TOOL_NAMES = TOOL_LIST.map((tool) => tool.name);

const backticked = (text: string): ReadonlyArray<string> => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? "");
const toolMentions = (text: string): ReadonlyArray<string> =>
  backticked(text).filter((word) => /^[a-z]+(?:_[a-z]+)+$/.test(word));

/** The markdown under `## <heading>`, up to the next `## ` heading. */
const section = (markdown: string, heading: string): string => {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`no section "${heading}"`);
  const end = markdown.indexOf("\n## ", start + 1);
  return markdown.slice(start, end === -1 ? undefined : end);
};

const withoutFrontmatter = (markdown: string): string => markdown.replace(/^---\n[\s\S]*?\n---\n/, "");

describe("card kinds stay in sync with CARD_KINDS", () => {
  it.each([SKILL, PLUGIN_SKILL])("%s lists every card kind in its Cards table", (path) => {
    const rows = [...section(read(path), "Cards").matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
    expect([...rows].sort()).toEqual([...CARD_KINDS].sort());
  });

  it("the Pi extension offers every card kind and edge style", () => {
    const tools = new Map<string, PiTool>();
    draughExtension(
      { on: () => {}, registerCommand: () => {}, registerTool: (tool) => tools.set(tool.name, tool) },
      {},
    );
    expect(tools.get("draugh_write_card")?.parameters.properties["kind"]).toMatchObject({ enum: CARD_KINDS });
    expect(tools.get("draugh_connect_cards")?.parameters.properties["style"]).toMatchObject({ enum: EDGE_STYLES });
  });
});

describe("the skill has one canonical body", () => {
  it("Claude imports the shared working agreements", () => {
    expect(read("CLAUDE.md").trim()).toBe("@AGENTS.md");
  });

  it("the plugin skill differs only in its description and its mark-delivery section", () => {
    const canonical = withoutFrontmatter(read(SKILL));
    const plugin = withoutFrontmatter(read(PLUGIN_SKILL));
    expect(plugin.replace(section(plugin, "How marks reach you"), "")).toBe(
      canonical.replace(section(canonical, "Connect"), ""),
    );
    expect(section(plugin, "How marks reach you")).toContain("draugh watch --marks");
  });
});

describe("docs and prompts name the live tool surface", () => {
  it("gives the same visual guidance at each agent entry point", () => {
    for (const text of [
      SERVER_INSTRUCTIONS,
      LLMS_TXT_CONTENT,
      DESIGN_GUIDE_MARKDOWN,
      read(SKILL),
      read(PLUGIN_SKILL),
      read("extensions/draugh.js"),
    ]) {
      expect(text).toContain("Start with one idea");
      expect(text).toContain("Use one self-contained card for most questions");
      expect(text).toContain("named frame");
      expect(text).not.toContain("Lead with a visual for explanations");
      expect(text).not.toContain("Start with one self-contained card");
    }
  });

  it("README lists every MCP tool once and states the live count", () => {
    const readme = read("README.md");
    const table = readme.slice(readme.indexOf("| Group | Tools |"), readme.indexOf("Every write returns"));
    expect([...toolMentions(table)].sort()).toEqual([...TOOL_NAMES].sort());
    expect(readme).toContain(`The ${TOOL_NAMES.length} tools share one handler contract`);
    expect(read("docs/api-contract.md")).toContain(`The ${TOOL_NAMES.length} MCP tools`);
  });

  it("the design guide's MCP tool list is the live tool list, and it names all four palettes", () => {
    const publishing = section(DESIGN_GUIDE_MARKDOWN, "Publishing");
    const list = publishing.slice(publishing.indexOf("Via MCP tools"), publishing.indexOf("Via CLI"));
    expect(toolMentions(list)).toEqual(TOOL_NAMES);
    expect(PALETTES).toEqual(["light", "peach", "black", "night"]);
    const guide = DESIGN_GUIDE_MARKDOWN.replaceAll(/\s+/g, " ");
    expect(guide).toContain(`all four Draugh palettes (${PALETTES.join(", ")})`);
    expect(guide).toContain("Light, Cream Peach, Black, and Night");
  });

  it.each([
    ["the design guide", DESIGN_GUIDE_MARKDOWN],
    ["llms.txt", LLMS_TXT_CONTENT],
    ["the setup snippet", AGENT_SETUP_MARKDOWN],
  ])("%s mentions only MCP tools that exist", (_name, text) => {
    expect(toolMentions(text).filter((name) => !TOOL_NAMES.includes(name))).toEqual([]);
  });

  it("every relative markdown link resolves to a file in the repository", () => {
    const docs = [
      "README.md",
      "AGENTS.md",
      "CONTEXT.md",
      ...readdirSync(resolve(root, "docs")).map((f) => `docs/${f}`),
    ];
    const broken = docs
      .filter((path) => path.endsWith(".md"))
      .flatMap((path) =>
        [...read(path).matchAll(/\]\((?!https?:|#)([^)#\s]+)/g)]
          .map((m) => m[1] ?? "")
          .filter((target) => !existsSync(resolve(root, dirname(path), target)))
          .map((target) => `${path} -> ${target}`),
      );
    expect(broken).toEqual([]);
  });
});

/**
 * Byte ceilings for every agent-facing text surface (tokens are roughly bytes / 4). A surface that outgrows its
 * ceiling fails here: cut the text, or raise the number in the same change so the growth is reviewed.
 */
const BUDGET_BYTES: Readonly<Record<string, number>> = {
  "AGENTS.md": 1_500,
  "CLAUDE.md": 16,
  "CONTEXT.md": 3_700,
  "PERF.md": 18_000,
  "README.md": 11_100,
  "docs/agent-events.md": 8_900,
  "docs/api-contract.md": 6_100,
  "docs/connecting-agents.md": 5_200,
  "docs/deploying.md": 7_200,
  [SKILL]: 5_300,
  [PLUGIN_SKILL]: 5_600,
  SERVER_INSTRUCTIONS: 1_200,
  CHANNEL_INSTRUCTIONS: 400,
  LLMS_TXT_CONTENT: 7_500,
  DESIGN_GUIDE_MARKDOWN: 29_400,
  AGENT_SETUP_MARKDOWN: 1_300,
};

const PROMPT_CONSTANTS: Readonly<Record<string, string>> = {
  SERVER_INSTRUCTIONS,
  CHANNEL_INSTRUCTIONS,
  LLMS_TXT_CONTENT,
  DESIGN_GUIDE_MARKDOWN,
  AGENT_SETUP_MARKDOWN,
};

const markdownIn = (dir: string): ReadonlyArray<string> =>
  readdirSync(resolve(root, dir))
    .filter((file) => file.endsWith(".md"))
    .map((file) => (dir === "." ? file : `${dir}/${file}`));

const agentTextBytes = (): Readonly<Record<string, number>> => ({
  ...Object.fromEntries(
    [...markdownIn("."), ...markdownIn("docs"), SKILL, PLUGIN_SKILL].map((path) => [
      path,
      Buffer.byteLength(read(path)),
    ]),
  ),
  ...Object.fromEntries(Object.entries(PROMPT_CONSTANTS).map(([name, text]) => [name, Buffer.byteLength(text)])),
});

describe("agent-facing text budget", () => {
  it("every surface has a byte ceiling and stays under it", () => {
    const measured = agentTextBytes();
    expect(Object.keys(measured).sort()).toEqual(Object.keys(BUDGET_BYTES).sort());
    const over = Object.entries(measured)
      .filter(([name, bytes]) => bytes > (BUDGET_BYTES[name] ?? 0))
      .map(([name, bytes]) => `${name}: ${bytes} bytes > ${BUDGET_BYTES[name]}`);
    expect(over).toEqual([]);
  });
});
