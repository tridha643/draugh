# Working agreements

- Never merge a PR without explicit approval in the current conversation.
- Use temporary Boards or in-memory fakes. Never touch live `.board/` data.
- Read [CONTEXT.md](CONTEXT.md) for domain terms.
- Use GitHub-hosted CI for `pnpm check`, `pnpm --dir web test`, `pnpm web:check` and PR mutations. Fix failures without weakening tests, TypeScript, lint or Fallow settings.
- Use Actions → CI → Run workflow for full source mutations or benchmarks. Test killable survivors. Only equivalent mutants belong in `mutation-verdicts.json`.
- Keep both Draugh skills in sync. Run tests with Docker available.
- `pnpm tla` checks `models/`. Move models from `models/open/` once fixed.
