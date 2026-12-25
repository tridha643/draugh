# Evals

Each case replays a failure agents had in real use, rebuilt with made-up data. It runs Claude Code
against this repo's own server, tools, skill and docs, then checks the result with code.

```sh
pnpm evals                                 # every case, 3 trials each
pnpm evals --case rename,five --trials 5   # cases by id prefix
pnpm evals --ref origin/main --case five   # the same cases on another commit
```

`--ref` takes the server, tools, skill and docs from that commit. The cases, `evals/home` and the built web
app still come from your checkout. Compare a change with `--ref origin/main` before you open a PR.
Results differ between runs, so use at least 3 trials.

You need Docker, a built web app (`pnpm web:build`) and a Claude subscription login. Runs never use an
API key. Each trial gets an empty Claude config, its own Draugh and a throwaway database, so your
settings and Boards stay as they are. Each job uses about 300 MB, plus one shared browser.

## Edit what Claude sees

| Part | Where |
| --- | --- |
| Tools and server instructions | `src/adapters/mcp/` |
| Design guide and review prompt | `src/domain/api.ts`, `src/domain/review-notice.ts` |
| Skill | `plugin/skills/draugh/` |
| Repo docs, for cases that edit this repo | `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md` |
| Your global `CLAUDE.md` | `evals/home/CLAUDE.md` |
| System prompt | `evals/home/system-prompt.md`, added to Claude Code's own |

Uncommitted edits count, except code edits in cases that edit this repo. Those cases give Claude a shell,
so only run them on commits you trust. Tested on Linux only.

## Cases

Cases live in `evals/cases/`. `history` says what went wrong. `split` says how to use the score:

- `tune`: improve prompts and tools against these.
- `held`: the same failure with other data. Look at the score, but don't tune against it.
- `guard`: passes today and should stay that way.

Results go to `evals/results/`: every transcript, a picture of each Board and `results.json`.
