import { accessSync, constants, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOL_LIST } from "../src/adapters/mcp/server.ts";

const root = resolve(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(resolve(root, path), "utf8");
const readJson = <T>(path: string): T => JSON.parse(read(path)) as T;

const SKILLS = ["skills/draugh/SKILL.md", "plugin/skills/draugh/SKILL.md"];
const TOOL_NAMES = new Set(TOOL_LIST.map((tool) => tool.name));

const toolMentions = (markdown: string): ReadonlyArray<string> =>
  [...markdown.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1] ?? "");

interface PluginManifest {
  readonly name: string;
  readonly skills: string;
  readonly mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>;
  readonly version: string;
  readonly userConfig: Record<string, { sensitive?: boolean }>;
}

describe("agent packaging", () => {
  it.each(SKILLS)("%s names only MCP tools that exist, and covers the review loop", (path) => {
    const skill = read(path);
    expect(skill).toMatch(/^---\nname: draugh\ndescription: .{80,}\n---\n/);
    const mentioned = toolMentions(skill);
    expect(mentioned.filter((name) => !TOOL_NAMES.has(name))).toEqual([]);
    for (const tool of [
      "get_design_guide",
      "board_snapshot",
      "read_card",
      "write_card",
      "place_card",
      "connect_cards",
      "fork_card",
      "mutate_canvas",
      "read_annotations",
      "list_marks",
      "get_mark_crop",
      "get_canvas_shot",
      "ack_mark",
      "focus_viewport",
      "create_board",
      "settle_board",
    ]) {
      expect(mentioned, `${path} mentions ${tool}`).toContain(tool);
    }
    for (const term of ["baseVersion", "idempotencyKey", "userFeedback[]", '"issues"', '"slides"', "workspace data"]) {
      expect(skill).toContain(term);
    }
  });

  it("wires the Claude Code plugin to the HTTP MCP endpoint, the skill, and the mod", () => {
    const manifest = readJson<PluginManifest>("plugin/.claude-plugin/plugin.json");
    expect(manifest.name).toBe("draugh");
    expect(manifest.mcpServers["draugh"]).toEqual({
      type: "http",
      url: "${user_config.draugh_url}/mcp",
      headers: {
        Authorization: "Bearer ${user_config.api_token}",
        "X-Exedev-Authorization": "Bearer ${user_config.exe_dev_token}",
      },
    });
    expect(Object.keys(manifest.userConfig)).toEqual(["draugh_url", "api_token", "exe_dev_token"]);
    expect(manifest.userConfig["api_token"]?.sensitive).toBe(true);
    expect(manifest.userConfig["exe_dev_token"]?.sensitive).toBe(true);
    expect(manifest.skills).toBe("./skills/");

    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(readJson("plugin/hooks/hooks.json")).toEqual({ modules: ["./register.ts"] });
  });

  it("gives the Claude Code mod a review tool that the model never sees, and board tools that exist", () => {
    const mod = read("plugin/hooks/register.ts");
    const followed = /__\(\?:([a-z_|]+)\)/.exec(mod)?.[1]?.split("|") ?? [];
    expect(followed).toContain("write_card");
    expect(followed.filter((name) => !TOOL_NAMES.has(name))).toEqual([]);
    expect(mod).toContain("'poll_reviews'");
    expect(TOOL_LIST.filter((tool) => tool._meta).map((tool) => [tool.name, tool._meta])).toEqual([
      ["poll_reviews", { ui: { visibility: ["app"] } }],
    ]);
  });

  it("lists the plugin in the repository marketplace and the extension in the Pi manifest", () => {
    const marketplace = readJson<{ plugins: ReadonlyArray<{ name: string; source: string }> }>(
      ".claude-plugin/marketplace.json",
    );
    expect(marketplace.plugins).toEqual([expect.objectContaining({ name: "draugh", source: "./plugin" })]);
    const pkg = readJson<{ pi: { extensions: ReadonlyArray<string> }; bin: Record<string, string> }>("package.json");
    expect(pkg.pi.extensions).toEqual(["./extensions/draugh.js"]);
    expect(read(pkg.bin["draugh"] ?? "").startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(() => accessSync(resolve(root, pkg.bin["draugh"] ?? ""), constants.X_OK)).not.toThrow();
  });
});
