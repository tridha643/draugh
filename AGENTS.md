# Working agreements

- **Never merge without explicit approval.** No PR merges by any mechanism unless the user approves that merge in the current conversation.
- **Checks are one `&&` chain.** `pnpm check` runs `@effect/tsgo` (`tsc --noEmit`), `oxlint` (`@gdp-ts/core` strict + `anti-slop` + `@interfere/landmines`), `oxfmt --check`, `fallow`, `fallow architecture`, `vitest run`, and `git diff HEAD --check`.
- **Boundaries live in `.fallowrc.json`.** `domain -> []`, `ports -> [domain]`, `control -> [domain, ports]`, `adapters -> [domain, ports]`, `main -> [adapters, control, domain, ports]`, `testing -> all`. Fix code or imports when a boundary fails; do not weaken config.
- **Keep complexity low.** `maxCyclomatic: 10` and `maxCognitive: 10` apply to all files under `src/`.
- **Changed code keeps a 100% mutation score.** Run `pnpm mutate` after changes under `src/`. Surviving killable mutants get tests; only genuinely equivalent mutants belong in `mutation-verdicts.json`.
- **Shared test helpers live under `test/`.** Never put shared test helpers under `src/` so `fallow mutation` scores only product code.
- **No blocking design linter.** Card authoring follows the on-demand Sideshow-based design guide (`GET /guide` / `get_design_guide`) with built-in SVG/form kit CSS, optional HTML kits (`issues`, `slides`), and semantic theme tokens across all four palettes; never block card writes with `422` style lint.
- **Never touch live `.board/` data in tests.** Always use `mkdtempSync` temp directories or in-memory fakes.
- **`CONTEXT.md` is the domain glossary.** Use its terms consistently across code, tests, and docs.
