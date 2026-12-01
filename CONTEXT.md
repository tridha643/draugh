# Domain Glossary

- **Board**: A local git-backed spatial workspace stored in `.board/`, containing cards, lineage edges, human red-pen marks, assets, and a monotonic `seq` event counter.
- **Card**: A single-kind artifact (`"html" | "md" | "diff" | "shader" | "x-post" | "image"`) mapped 1:1 to `.board/cards/<id>.*`, positioned on the 2D floor by a `Frame` (`x, y, w, h, zIndex`) and versioned by SHA-256 `baseVersion` + git commits.
- **Mark**: A human-authored red-pen Excalidraw annotation (`perfect-freehand` crimson strokes, `roughjs` seeded shapes, and/or `Caveat` margin note `#m1`) layered above cards; agents acknowledge via `seen_by` (`seen | working | addressed`), while only humans resolve marks.
- **Instance (`name@label`)**: Authenticated caller identity (`tri@mac` via Tailscale WhoIs for humans, or `codex@vps-1` via device-code bearer grant for agents).
- **Delivered-Once `userFeedback[]`**: Per-instance watermark draining undelivered human marks once on every agent write/mutation response (`write_card`, `place_card`, `revert_card`, `ack_mark`) so agents see feedback without polling.
- **Wire Views (`views.ts`)**: Explicit response projections (`cardWriteView`, `boardListView`, `mcpCardDetailView`, `markSummaryView`) that prevent raw HTML echo on writes/lists and cap default `read_card` text at `8_000` chars.
- **Sandbox (`/s/:id`)**: Isolated iframe origin/port (`:4243`) serving HTML cards with `sandbox="allow-scripts"` (never `allow-same-origin`), explicit `CDN_ALLOWLIST` CSP, active palette CSS variables (`light | black | night`), and an oscillation-guarded `ResizeObserver` bridge.
- **Silent `ds:validate`**: Server-side design-system linter enforcing `rules/tri-site.rules.json` (`tri-site` + `void` black) on agent HTML writes before git commit, returning `422 design_lint_failed` with `issues[]` + `nextSteps[]` strictly to agents.
