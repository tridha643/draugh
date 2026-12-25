import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const HOME_TEMPLATE = join(import.meta.dirname, "home");

/** The subscription's short-lived access token. Copying the login file instead could sign the person out. */
const subscriptionToken = () => {
  const { claudeAiOauth } = JSON.parse(readFileSync(join(homedir(), ".claude/.credentials.json"), "utf8"));
  if (claudeAiOauth.expiresAt < Date.now() + 600_000)
    throw new Error("The Claude login expires soon. Run claude once.");
  return claudeAiOauth.accessToken;
};

/** A clean config folder from evals/home, plus this repo's plugin with its server pointed at the test Draugh. */
function prepare({ repo, dir, draugh }) {
  const config = join(dir, "claude");
  const plugin = join(dir, "plugin");
  if (existsSync(config)) return { config, plugin, mcp: join(dir, "mcp.json") };
  cpSync(HOME_TEMPLATE, config, { recursive: true });
  cpSync(join(repo, "plugin"), plugin, { recursive: true });
  rmSync(join(plugin, "hooks"), { recursive: true });
  const manifest = join(plugin, ".claude-plugin/plugin.json");
  const { mcpServers: _, userConfig: __, types: ___, ...rest } = JSON.parse(readFileSync(manifest, "utf8"));
  writeFileSync(manifest, JSON.stringify(rest));
  const mcp = join(dir, "mcp.json");
  const headers = { Authorization: `Bearer ${draugh?.token}` };
  writeFileSync(
    mcp,
    JSON.stringify({ mcpServers: draugh ? { draugh: { type: "http", url: `${draugh.url}/mcp`, headers } } : {} }),
  );
  return { config, plugin, mcp };
}

const resultText = (content) =>
  typeof content === "string" ? content : content.map((part) => part.text ?? `[${part.type}]`).join("\n");

const partsOf = ({ message }) => (Array.isArray(message?.content) ? message.content : []);

const callsIn = (events) => {
  const parts = events.flatMap(partsOf);
  const results = new Map(parts.filter((part) => part.type === "tool_result").map((part) => [part.tool_use_id, part]));
  return parts
    .filter((part) => part.type === "tool_use")
    .map(({ id, name, input }) => {
      const { content = "", is_error = false } = results.get(id) ?? {};
      return { tool: name.replace("mcp__draugh__", ""), input, output: resultText(content), isError: is_error };
    });
};

const parse = (line) => {
  try {
    return [JSON.parse(line)];
  } catch {
    return [];
  }
};

const argumentsFor = ({ mcp, plugin, model, effort, tools, resume }) => {
  const system = join(HOME_TEMPLATE, "system-prompt.md");
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    model,
    "--effort",
    effort,
    "--permission-mode",
    "bypassPermissions",
    "--tools",
    tools.join(","),
    "--strict-mcp-config",
    "--mcp-config",
    mcp,
    "--plugin-dir",
    plugin,
    ...(existsSync(system) ? ["--append-system-prompt", readFileSync(system, "utf8")] : []),
    ...(resume ? ["--resume", resume] : []),
  ];
};

/** The turn's last event. Only a timed-out turn may end without a good one. */
const resultOf = (events, isTimeout, stderr) => {
  const result = events.findLast((event) => event.type === "result") ?? { is_error: true, result: stderr };
  if (result.is_error && !isTimeout) throw new Error(`claude failed: ${result.subtype} ${result.result}`);
  return { total_cost_usd: 0, duration_ms: 0, ...result };
};

/** Stops a run that is billed to an API key instead of the subscription. */
const sessionOf = (events) => {
  const { session_id, apiKeySource } = events.find((event) => event.subtype === "init");
  if (apiKeySource !== "none") throw new Error(`Expected the subscription login, got ${apiKeySource}`);
  return session_id;
};

/** Runs one `claude -p` turn and returns its tool calls, final text and cost. */
export async function runClaude({
  repo,
  dir,
  cwd,
  draugh,
  prompt,
  model,
  effort,
  tools,
  databaseUrl,
  timeoutMs,
  resume,
}) {
  const { config, plugin, mcp } = prepare({ repo, dir, draugh });
  const child = spawn("claude", argumentsFor({ mcp, plugin, model, effort, tools, resume }), {
    cwd,
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    // why: only these variables pass through, so no API key or base URL can move the run off the subscription.
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      LANG: "C.UTF-8",
      CLAUDE_CONFIG_DIR: config,
      CLAUDE_CODE_OAUTH_TOKEN: subscriptionToken(),
      DISABLE_AUTOUPDATER: "1",
      DRAUGH_TEST_DATABASE_URL: databaseUrl,
    },
  });
  child.stdin.end(prompt);
  const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr)]);
  const events = stdout.split("\n").flatMap(parse);
  const isTimeout = child.killed;
  const result = resultOf(events, isTimeout, stderr);
  return {
    calls: callsIn(events),
    isTimeout,
    session: sessionOf(events),
    final: result.result,
    costUsd: result.total_cost_usd,
    ms: result.duration_ms,
    transcript: stdout,
  };
}
