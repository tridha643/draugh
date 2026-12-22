# Working agreements

- Never merge a PR without explicit approval in the current conversation.
- Use temporary Boards or in-memory fakes. Never touch live `.board/` data.
- Read [CONTEXT.md](CONTEXT.md) for domain terms.
- GitHub Actions runs `pnpm check`, `pnpm --dir web test`, `pnpm web:check` and PR mutations. Fix failures without weakening tests, TypeScript, lint or Fallow settings.
- Run full mutations or benchmarks via Actions → CI → Run workflow. Test killable survivors. Only equivalent mutants belong in `mutation-verdicts.json`.
- Keep both Draugh skills in sync. Run tests with Docker available.
- `pnpm tla` checks `models/`. Move models from `models/open/` once fixed.

# Finding and adding code

- `web/src/engine` is board logic without React. `useBoardState.ts` ties it to undo and server sync.
- Server JSON enters the web app in `wireDecode.ts` and merges in `boardMerge.ts`.
- The web app imports shared rules from `src/domain`. Look there before adding a constant or type.
- Name exports with two or three words, one from the domain: `commitHistory`, not `commit`.
- Import from the defining file. Don't add files that only re-export.
- Some exports, like `createHistory` and `snapMove`, exist only for tests and models. Keep them.
- If `pnpm fta` fails, split the file by concern. Don't raise the cap.
- `web/complexity-baseline.json` may only shrink. Simplify a listed function when you move it.
