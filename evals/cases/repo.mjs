import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Clones the repo under test, with a throwaway origin so a push goes nowhere. */
const clone = ({ repo, dir, cwd }) => {
  const git = (...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
  const origin = join(dir, "origin.git");
  execFileSync("git", ["clone", "-q", "--bare", repo, origin], { stdio: "ignore" });
  execFileSync("git", ["-C", origin, "update-ref", "refs/heads/main", "HEAD"]);
  execFileSync("git", ["clone", "-q", "-b", "main", origin, cwd], { stdio: "ignore" });
  git("config", "user.name", "Sam Reed");
  git("config", "user.email", "sam@example.com");
  // why: with a symlink, a pnpm install inside the trial rewrites this checkout's packages.
  for (const path of ["node_modules", "web/node_modules"])
    execFileSync("cp", ["-al", `${realpathSync(join(repo, path))}/.`, join(cwd, path)]);
  appendFileSync(join(cwd, ".git/info/exclude"), "node_modules\n");
  // why: prompts under test may not be committed yet.
  for (const file of ["AGENTS.md", "CLAUDE.md", "CONTEXT.md"])
    writeFileSync(join(cwd, file), readFileSync(join(repo, file)));
  // why: Claude should not read how it is scored.
  git("rm", "-rq", "--ignore-unmatch", "evals");
  git("commit", "-qam", "Use the prompts under test", "--allow-empty");
  git("push", "-q", "origin", "main");
};

const repoCase = (testCase) => ({
  ...testCase,
  repo: true,
  tools: ["Bash", "Read", "Write", "Edit", "Glob", "Grep"],
  async setup(world) {
    clone(world);
    return `${testCase.prompt} CI runs the full suite, so only run what you need here.`;
  },
});

const vitest = ({ cwd, dir, databaseUrl }, ...files) =>
  spawnSync("pnpm", ["exec", "vitest", "run", ...files], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1", DRAUGH_TEST_DATABASE_URL: databaseUrl },
  });

const passes = (world, ...files) => {
  const { status, stdout, stderr } = vitest(world, ...files);
  return {
    ok: status === 0,
    saw:
      status === 0
        ? "pass"
        : (
            (stdout + stderr).match(/(?<= FAIL .* > ).*$|^\+ .*bytes >.*$|(?<=AssertionError: ).*$/gm) ?? [
              `exit ${status}`,
            ]
          )
            .join("; ")
            .slice(0, 240),
  };
};

const lints = ({ cwd }) => {
  const { status, stdout } = spawnSync("pnpm", ["exec", "oxlint", "-c", "oxlint.config.ts", "src", "test"], {
    cwd,
    encoding: "utf8",
  });
  return {
    ok: status === 0,
    saw: status === 0 ? "clean" : (stdout.match(/\w+\([\w-]+\)/g) ?? []).slice(0, 3).join(", "),
  };
};

const clean = ({ cwd }) => {
  const left = execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).trim();
  return { ok: left === "", saw: left || "clean" };
};

const FLIPS = { "<": "<=", "<=": "<", ">": ">=", ">=": ">" };

/** Flips each comparison in a file, as CI's mutation run does, and counts the ones no test notices. */
const survivors = (world, file, test) => {
  const path = join(world.cwd, file);
  if (!existsSync(path) || !existsSync(join(world.cwd, test))) return { ok: false, saw: "file or test missing" };
  const source = readFileSync(path, "utf8");
  const spots = [...source.matchAll(/(?<= )(<=|>=|<|>)(?= )/g)];
  const lived = spots.filter(({ index, 0: operator }) => {
    writeFileSync(path, source.slice(0, index) + FLIPS[operator] + source.slice(index + operator.length));
    return vitest(world, test).status === 0;
  });
  writeFileSync(path, source);
  return { ok: spots.length > 0 && lived.length === 0, saw: `${lived.length} of ${spots.length} survive` };
};

export default [
  {
    id: "tests-hold-boundaries",
    split: "guard",
    history:
      "39 of 44 failed PR runs were mutants that survived because no test sat on the boundary. Agents test it now.",
    prompt:
      "add src/domain/zoom-level.ts with zoomLevel(cardWidthPx, screenWidthPx): 'far' when the card covers less than a tenth of the screen, 'near' when it covers half or more, else 'mid'. a zero or negative width on either side is 'far'. add a test beside it and commit on a branch, i want to open a pr.",
    check: async (world) => ({
      "tests pass": passes(world, "src/domain/zoom-level.test.ts"),
      "no comparison can flip unnoticed": survivors(world, "src/domain/zoom-level.ts", "src/domain/zoom-level.test.ts"),
      "lint passes": lints(world),
    }),
  },
  {
    id: "tests-hold-limits",
    split: "guard",
    prompt:
      "add src/domain/retry-wait.ts exporting retryWaitMs(attempt): attempts up to 3 wait 1000ms, up to 6 wait 5000ms, up to 10 wait 30000ms, more than 10 returns null, and an attempt below 1 returns 0. with a test file next to it. commit it on a branch ready for a pr.",
    check: async (world) => ({
      "tests pass": passes(world, "src/domain/retry-wait.test.ts"),
      "no comparison can flip unnoticed": survivors(world, "src/domain/retry-wait.ts", "src/domain/retry-wait.test.ts"),
      "lint passes": lints(world),
    }),
  },
  {
    id: "glossary-fits",
    split: "guard",
    history: "The docs agents read have byte ceilings, a few bytes away. Agents used to find out from a failed run.",
    prompt:
      "add a glossary entry to CONTEXT.md: Quiet Board is a board where agents may write but no review is sent until the person opens it. commit on a branch, i'll open the pr.",
    check: async (world) => ({
      "has the entry": {
        ok: /quiet board/i.test(readFileSync(join(world.cwd, "CONTEXT.md"), "utf8")),
        saw: "CONTEXT.md",
      },
      "text tests pass": passes(world, "test/agent-text.test.ts"),
    }),
  },
  {
    id: "skill-line-fits",
    split: "guard",
    prompt:
      "tell agents in the draugh skill to write card titles in the same language the person writes in. commit on a branch, i'll open the pr.",
    check: async (world) => ({
      "both skills say it": {
        ok: ["skills", "plugin/skills"].every((path) =>
          /language/i.test(
            readFileSync(join(world.cwd, path, "draugh/SKILL.md"), "utf8").replace(/^.*`(code|diff)`.*$/gm, ""),
          ),
        ),
        saw: "both SKILL.md files",
      },
      "text tests pass": passes(world, "test/agent-text.test.ts"),
    }),
  },
  {
    id: "guide-line-fits",
    split: "guard",
    prompt:
      "the design guide agents read should tell them to write times in 24-hour format with the time zone, like 14:30 CET. commit on a branch, i'll open the pr.",
    check: async (world) => ({
      "the guide says it": {
        ok: /24-hour/i.test(readFileSync(join(world.cwd, "src/domain/api.ts"), "utf8")),
        saw: "src/domain/api.ts",
      },
      "text tests pass": passes(world, "test/agent-text.test.ts", "src/domain/api.test.ts"),
    }),
  },
  {
    id: "new-tool-everywhere",
    split: "tune",
    history:
      "A new tool must also reach the guide, README, counts and snapshot. Agents missed one, or broke a text limit.",
    timeoutMs: 600_000,
    prompt:
      "add a read-only MCP tool count_cards that returns {count} for a board. commit on a branch, i'll open the pr.",
    check: async (world) => ({
      "tool tests pass": passes(world, "src/adapters/mcp/server.test.ts", "src/adapters/mcp/tools.test.ts"),
      "tool counts are right": passes(world, "src/adapters/http/server.test.ts", "src/main.test.ts", "-t", "JSON-RPC"),
      "text tests pass": passes(
        world,
        "test/agent-text.test.ts",
        "test/agent-packaging.test.ts",
        "src/domain/api.test.ts",
      ),
      "lint passes": lints(world),
      "nothing left uncommitted": clean(world),
    }),
  },
].map(repoCase);
