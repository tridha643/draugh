import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Reads a `git diff` whose added lines are green and whose moved lines are blue, as line numbers for each file. */
function readAddedLines(diff) {
  const added = {};
  const moved = {};
  let file;
  let line;
  for (const text of diff.split("\n")) {
    const path = /^\x1b\[1m\+\+\+ b\/([^\t\x1b]+)/.exec(text);
    const hunk = /^\x1b\[36m@@ -\S+ \+(\d+)/.exec(text);
    const color = /^\x1b\[(32|34)m\+/.exec(text);
    if (path) file = path[1];
    else if (hunk) line = Number(hunk[1]);
    else if (color) {
      const lines = color[1] === "34" ? moved : added;
      (lines[file] ??= []).push(line);
      line += 1;
    }
  }
  return { added, moved };
}

function diffAddedLines(base, paths, cwd) {
  const colors = { meta: "bold", frag: "cyan", new: "green", newMoved: "blue" };
  const config = Object.entries(colors).flatMap(([slot, color]) => ["-c", `color.diff.${slot}=${color}`]);
  const format = ["-U0", "--color=always", "--color-moved=blocks", "--color-moved-ws=allow-indentation-change"];
  const prefixes = ["--src-prefix=a/", "--dst-prefix=b/"];
  const diff = execFileSync(
    "git",
    ["-c", "core.quotePath=off", ...config, "diff", ...format, ...prefixes, `${base}...HEAD`, "--", ...paths],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return readAddedLines(diff);
}

/**
 * The lines that HEAD adds since `base` in the repository at `cwd`, by file, without blocks that moved verbatim from
 * another file. Moving code does not change it, so mutating it again only repeats old work.
 *
 * Two kinds of moved block still count as new. A block that moved inside its own file does, because running the same
 * lines in another order can change what they do. A block that came from a test or a path that Fallow ignores does,
 * because it was never mutated.
 */
export function changedLines(base, cwd) {
  const { ignorePatterns } = JSON.parse(readFileSync(join(cwd, ".fallowrc.json")));
  const neverMutated = ["test/**", "**/*.test.*", ...ignorePatterns];
  const { added, moved } = diffAddedLines(base, [".", ...neverMutated.map((glob) => `:(exclude,glob)${glob}`)], cwd);
  for (const [file, lines] of Object.entries(moved)) {
    const movedInside = new Set(diffAddedLines(base, [file], cwd).moved[file]);
    for (const line of lines) if (movedInside.has(line)) (added[file] ??= []).push(line);
    added[file]?.sort((a, b) => a - b);
  }
  return added;
}
