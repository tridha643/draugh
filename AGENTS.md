# Working agreements

- Never merge a PR without explicit approval in this conversation.
- Use temporary Boards or in-memory fakes. Never touch live `.board/`. Read [CONTEXT.md](CONTEXT.md) for terms.
- CI runs `pnpm check`, `pnpm --dir web test`, `pnpm web:check` and PR mutations. Fix failures without weakening tests, TypeScript, lint or Fallow.
- Run full mutations or benchmarks via Actions → CI → Run workflow. Test killable survivors. Only equivalent mutants in mutation-verdicts.json.
- Sync both Draugh skills. Test with Docker.
- `pnpm pdd:setup`. Use the local `tla` skill for PDD (TLA-ts overrides TLC). `pnpm tla` checks `models/*.tla.ts`. Move fixed models out of `models/open/`.
