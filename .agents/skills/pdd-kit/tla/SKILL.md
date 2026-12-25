---
name: tla
description: Use TLA-ts for PDD protocol and state machine models in Draugh. Check invariants, investigate counterexamples and keep models in sync with the code.
---

# Draugh models

Use this workflow for all PDD modeling stages. Track TLA-ts checks separately from registered proof backends. Never register a TLA-ts model as PDD Kit’s built-in `tla` backend, which requires TLA+ modules and TLC receipts.

1. Write a bounded TypeScript model in `models/<name>.tla.ts`. Follow existing models for state, exported actions and invariants. State the bounds and omissions.
2. Import production transitions when possible. For copied behavior, list each relevant `path#declaration` in `models/copies.json`, including helpers. Only listed code is tracked for copies, even if the model also imports other transitions. CI checks both the named declarations and the handwritten model. Compare the transitions after changes to either side, then run `node scripts/model-drift.mjs --compared <name>`.
3. Run `node scripts/tla.mjs models/<name>.tla.ts` for a focused check and `pnpm tla` for the full suite. Investigate counterexamples without weakening properties. Keep unresolved reproductions in `models/open/`.
4. Report the command, bounds, result and any counterexample. A passing model check covers the explored states only. Never claim a Lean proof or a PDD Kit TLC receipt for it.
