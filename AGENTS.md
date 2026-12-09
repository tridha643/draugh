# Working agreements

- **Never merge without explicit approval.** No PR merges by any mechanism unless the user approves that merge in the current conversation.
- **`pnpm check` is the gate.** When it fails, fix the code. Never weaken `tsconfig.json`, `oxlint.config.ts`, `.fallowrc.json`, or a test to pass it.
- **Run `pnpm mutate` after changes under `src/`.** Surviving killable mutants get tests; only genuinely equivalent mutants belong in `mutation-verdicts.json`.
- **Never touch live `.board/` data.** Tests and experiments use `mkdtempSync` temp directories or in-memory fakes.
- **`CONTEXT.md` is the domain glossary.** Use its terms consistently across code, tests, and docs.
