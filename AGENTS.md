# Working agreements

- Never merge a PR without explicit approval in the current conversation.
- Use temporary Boards or in-memory fakes. Never touch live `.board/` data.
- Read [CONTEXT.md](CONTEXT.md) for domain terms.
- Run `pnpm check`. Fix failures without weakening tests, TypeScript, lint or Fallow settings.
- For `src/` changes run `pnpm mutate` (add `--allow-dirty` for uncommitted edits). Test killable survivors. Only equivalent mutants belong in `mutation-verdicts.json`.
- For browser changes run `pnpm --dir web test` and `pnpm web:check`.
- Keep both Draugh skills in sync. Run tests with Docker available.
- `pnpm tla` checks `models/`. Move models from `models/open/` once fixed.
