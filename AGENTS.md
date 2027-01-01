# Working agreements

- Never merge a PR without explicit approval in this conversation.
- Use temporary Boards or fakes; never touch live `.board/`. Read [CONTEXT.md](CONTEXT.md) for terms.
- CI runs `pnpm check`, `pnpm --dir web test`, `pnpm web:check`, `pnpm qa`, PR mutations. Run `pnpm check:static` on edits; never weaken checks.
- Run full mutations/benchmarks via Actions → CI → Run workflow. Test killable survivors; only equivalent mutants in `mutation-verdicts.json`.
- Sync both Draugh skills. Test with Docker.
- `pnpm pdd:setup`. Use local `tla` skill for PDD (TLA-ts overrides TLC). `pnpm tla` checks `models/*.tla.ts`; move fixed models out of `models/open/`.
