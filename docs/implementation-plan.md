# Desk — Implementation Plan

A local-first, Tailnet-accessible spatial workspace where humans review live artifacts with red-pen Excalidraw marks and AI agents (Claude Code, Codex, Pi, T3 Code) collaborate over a strict Effect v4 HTTP/MCP/CLI contract.

---

## 1. Locked Design & UX Spec (Paper Desktop)

Reference mockups live in `Desk — Spatial Agent Workspace` (3 artboards, all visually verified):

- **Three usable surface palettes:**
  - **Light** (`--ground-light: #FFFFFF`, `--surface-light: #F6F6F7`, `--rule-light: #E5E5EA`, `--mark-human-light: #D62839`)
  - **Pure Black** (`--void: #09090B`, `--void-surface: #111114`, `--void-rule: #232329`, `--mark-human: #F43F5E`)
  - **Night Indigo** (`--night: #101028`, `--screen: #0A0A1E`, `--ink: #F2F2F2`, `--soft: #ADB0D0`, `--faint: #7275A0`, `--rule: #2A2C57`, `--blue: #2F3CFF`, `--blue-soft: #98A0FF`) — lifted from `tri-site.vercel.app`
- **Typography:** `Geist Serif` / `Newsreader` (`400` only), `Instrument Sans` (`400`–`500`, never bold), `IBM Plex Mono` (`400`–`500`), and `Caveat` reserved **strictly** for human marks.
- **Zero-slop chrome:**
  - No top viewport header bar, no prompt box, no side chat, no `@effect/ui-devtools` sidebar, and no chunky card widget headers—cards sit directly on the drafting floor with `3px` architectural corners and bare `11px` mono frame labels floating above them.
  - **Icon-first collapsible bottom dock:** Default collapsed bar exposes 4 core icons (`Select`, `Pen`, `Arrow`, `Note`) + `+` (expand secondary `Hand`, `Rect`, `Oval`, `Line`, `Text`, `Erase`) + `⌄` (tuck away). Compact zoom/undo/fit icons bottom-left; 3-dot palette switcher (`Light` / `Black` / `Night`) bottom-right.
  - **Composio Bayer-8 ordered dither:** `162°` diagonal sine-wave halftone (`bayer8`, `2px` pixel blocks) rendered as a camera-synced `<Background>`.
- **Hybrid canvas voice (pure MIT engine — tldraw UX + Excalidraw primitives):**
  - **System layer = tldraw UX precision:** Single CSS-transformed DOM world (`120fps`), smooth single-stroke cobalt/periwinkle lineage connectors, marquee box-select, 4-corner resize, alignment snap guides, zoom-to-cursor, `⌘Z`/`⌘⇧Z` command stack, `Node.moveBefore` persistent iframes + 2× PNG LOD.
  - **Human layer = Excalidraw tactile ink:** `perfect-freehand` (MIT) variable-pressure crimson brush strokes + `roughjs` (MIT) double-stroke sketchy rectangles/ellipses/hachure with stored seeds + `fractional-indexing` (CC0), rendered in a dedicated SVG layer natively stacked **above** all live cards. Zero watermark, zero proprietary SDK.
- **Pure human Artifact Deep Dive:** Full-stage live artifact modal with a single `44px` icon header (`v1 / v2 / v3`, desktop/mobile icons, red-pen toggle, copy, open, close) and direct red-pen markups on top of the artifact—**zero code wall and zero linter UI**.

---

## 2. Architecture & Repo Structure (Modeled on `tridha643/x-bookmarks`)

Hexagonal Effect v4 layout enforced by `.fallowrc.json` (`domain -> []`, `ports -> [domain]`, `control -> [domain, ports]`, `adapters -> [domain, ports]`, `main -> all`, `test -> all`; `maxCyclomatic: 10`, `maxCognitive: 10`, `100%` changed-code mutation score):

```text
desk/
├── rules/
│   └── tri-site.rules.json          # Agent-only ds:validate ruleset (tri-site + void black)
├── tools/oxlint/anti-slop/          # Ported verbatim from x-bookmarks
├── src/
│   ├── domain/
│   │   ├── api.ts                   # Effect v4 Schemas, DeskApiHandlers, ApiErrorEnvelope, openApiDocument()
│   │   ├── views.ts                 # Wire projections (cardWriteView, boardListView, mcpCardDetailView, markSummaryView)
│   │   ├── limits.ts                # Edge ceilings (MAX_BODY_BYTES, MAX_CARD_BYTES, PART_TEXT_CAP, MAX_HOLD_CONNECTIONS)
│   │   ├── board.ts                 # CARD_KINDS, CardId, MarkId, InstanceId (name@label), Frame, Palette, parseTweetRef
│   │   ├── article.ts               # Ported from x-bookmarks (Draft.js X Article → Markdown)
│   │   └── env.ts                   # Typed host, port, sandboxPort, boardDir, tailnetOnly
│   ├── ports/
│   │   ├── errors.ts                # Data.TaggedError types (Conflict, LintFailed, Forbidden, NotFound)
│   │   ├── git-store.ts             # Semaphore(1) git commits, SHA-256 baseVersion, history, revert
│   │   ├── capture.ts               # Pool(2) 2x Chromium PNG LOD + crimson mark SVG crop compositor
│   │   ├── hydrator.ts              # FxTwitter v2 + vxtwitter + syndication fallback
│   │   ├── linter.ts                # Silent agent-side ds:validate runner
│   │   ├── auth.ts                  # Device-code enrollment, Tailnet WhoIs, scoped bearer grants
│   │   └── events.ts                # Monotonic seq bus, SSE fan-out, HMAC tailnet webhooks
│   ├── control/
│   │   ├── cards.ts                 # Precondition check → silent ds:validate → git commit → PNG → event
│   │   ├── marks.ts                 # Open marks, crop PNG, seen_by ack/reply, human-only resolve
│   │   ├── ingest.ts                # X post / X Article / thread ingest into .board/cards/*.x.json
│   │   └── auth.ts                  # Enroll, long-poll, human approve/revoke
│   ├── adapters/
│   │   ├── http/server.ts           # Pure node:http (/health, /llms.txt, /guide, /v1/*, /auth/*, /mcp, /a/:id)
│   │   ├── http/sandbox.ts          # /s/:id HTML wrapper: CSP + CDN_ALLOWLIST, palette CSS, oscillation-guarded bridge
│   │   ├── mcp/tools.ts             # Canonical TOOL_SPECS + defineTool<A>() via Schema.toJsonSchemaDocument + structuredContent
│   │   ├── mcp/server.ts            # Shared handleMcpPayload (Streamable HTTP + stdio MCP)
│   │   ├── mcp/__snapshots__/tools-list.snap
│   │   ├── fxtwitter/client.ts      # Ported from x-bookmarks
│   │   ├── git/store.ts             # Local .board/ git repo + per-instance idempotency store
│   │   ├── linter/ds-validate.ts    # Enforces tri-site + void rules before commit
│   │   ├── chromium/capture.ts      # Playwright 2x PNG capture pool + mark crop compositor
│   │   ├── auth/store.ts            # Device-code store + timingSafeEqual bearer + tailscale whois
│   │   └── events/bus.ts            # SSE stream + tailnet-only HMAC-SHA256 webhooks
│   └── main.ts                      # CLI + persistent macOS launchd daemon
├── web/                             # Vite + React 19 + pure MIT canvas (~35 KB: perfect-freehand + roughjs + fractional-indexing)
│   └── src/
│       ├── App.tsx                  # Single CSS-transformed DOM world + layered SVGs (lineage under cards, ink above cards)
│       ├── engine/
│       │   ├── camera.ts            # Pan, zoom-to-cursor, fit-to-board, world↔screen transforms
│       │   ├── interaction.ts       # Marquee box-select, 4-corner resize, snap guides, scrub eraser, ⌘Z/⌘⇧Z history
│       │   ├── bindings.ts          # Card-anchored smooth system arrows + attached margin note offsets
│       │   └── boardSync.ts         # Debounced user saves + SSE live patch application (skips x/y mid-drag)
│       ├── components/
│       │   ├── BayerBackground.tsx  # Camera-synced 162° Bayer-8 dither floor (Light / Black / Night)
│       │   ├── CollapsibleDock.tsx  # Icon-only collapsible dock (4 core + expand + tuck) + 3-palette switcher
│       │   └── DeepDiveModal.tsx    # Pure human Artifact Deep Dive (v1/v2/v3, viewport, red-pen overlay)
│       └── primitives/
│           ├── ArtifactCard.tsx     # Persistent sandboxed iframe (Node.moveBefore) ↔ 2x PNG LOD toggle
│           ├── XPostCard.tsx        # Native X Post / X Article card + global ⌘V URL paste handler
│           ├── InkLayer.tsx         # perfect-freehand tapered crimson strokes + roughjs seeded shapes/hachure
│           └── MarkNote.tsx         # Caveat crimson margin note anchored to target card
└── test/
    └── fakes.ts                     # Shared in-memory/tempdir fakes (never touches live .board/)
```

**Toolchain & CI Gate (`pnpm check`):**
`tsc --noEmit` (`@effect/tsgo` + TS 7) `&&` `oxlint` (`@gdp-ts/core` strict + `anti-slop` + `@interfere/landmines`) `&&` `oxfmt --check` `&&` `fallow` `&&` `fallow architecture` `&&` `vitest run` `&&` `git diff HEAD --check`.

---

## 3. Tailscale Transport, Auth & 12-Tool API Contract

### Transport, Sandbox & Asset Discipline (`sideshow.sh` patterns)
- **Tailnet HTTP or Tailscale Serve HTTPS:** Server binds `127.0.0.1:4242` + `<tailnet-ip>:4242` (refuses `0.0.0.0` and drops non-`100.64.0.0/10` source IPs). Works cleanly over direct WireGuard Tailnet HTTP *and*—now that `tldraw` is out—optionally over `tailscale serve` HTTPS (`https://desk.<tailnet>.ts.net`) with zero blanking and automatic `Tailscale-User-Login` headers.
- **Hardened `/s/:id` Sandbox:** HTML cards render on isolated port `:4243` inside `<iframe sandbox="allow-scripts">` (never `allow-same-origin`) with explicit `CDN_ALLOWLIST` CSP + main-origin `img-src`/`media-src`, injected active palette CSS variables + `#arrow` SVG defs, and an **oscillation-guarded `ResizeObserver` bridge** (`250ms` flip-guard + `350ms` trailing measure) to kill 2-cycle scrollbar reflow loops.
- **Safe Asset Serving (`/a/:id`):** Only raster images (`png/jpeg/gif/webp/avif`) serve `Content-Disposition: inline`; SVGs, HTML, JSON, and everything else force `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`.
- **Hard Edge Bounds (`limits.ts`):** `MAX_BODY_BYTES = 16 MiB`, `MAX_CARD_BYTES = 2 MiB` (`413`), `MAX_MARK_TEXT = 8_000` chars, `MAX_TITLE_CHARS = 500`, and `MAX_HOLD_CONNECTIONS = 32` across concurrent SSE + enroll long-polls (`503` beyond cap).

### Device-Code Agent Auth (`chirp.wiki` pattern)
1. Remote agent calls `POST /auth/enroll { name, label, host, requestedScopes }` → gets `{ enrollmentId, userCode, approveUrl }`.
2. Agent long-polls `GET /auth/enroll/:id?wait=60` (outside MCP).
3. Human on tailnet (verified via `tailscale whois`) clicks Approve → `POST /auth/approve { userCode, scopes }` → agent receives a one-time bearer token bound to `name@label` (`timingSafeEqual`).
4. **Scopes:** `read`, `write`, `ingest`, `webhooks`. Approving, revoking, deleting cards, and resolving marks (`POST /v1/marks/:id/resolve`) are **human-only** (`403` for agent tokens).

### Shared `DeskApiHandlers` Contract (HTTP `/v1/*` + Streamable HTTP `/mcp` + Stdio MCP + `desk` CLI)
- **Card Model (v1 locked):** Single-kind cards (`"html" | "md" | "diff" | "shader" | "x-post" | "image"`) mapped 1:1 to `.board/cards/<id>.*`; spatial proximity and lineage edges pair related artifacts on the canvas.
- **Strict Response-View Separation (`views.ts`):** Domain objects never hit the wire raw. `cardWriteView` omits echoed HTML bodies; `boardListView` omits sandboxed HTML bodies (the iframe loads `/s/:id` directly); `mcpCardDetailView` caps text at `8_000` chars (`truncated: true` + `rawUrl` unless `raw: true`).
- **4-Tier Feedback Loop:**
  1. **Delivered-once `userFeedback[]` piggybacking:** Every `write_card`, `place_card`, `revert_card`, and `ack_mark` response drains undelivered human marks once per caller `instance`, so active agents see red-pen feedback without polling.
  2. **SSE push:** `GET /v1/stream?since=<seq>` (`Last-Event-ID` resume, excludes caller's own `instance`).
  3. **Non-blocking cursor drain:** `list_marks?since=<seq>` between turns (never blocks MCP tool calls).
  4. **Optional tailnet webhooks:** `POST/DELETE /v1/webhooks` (HMAC-SHA256, tailnet/loopback destinations only).
- **Onboarding & Trust Boundary:** `GET /llms.txt` (1-page quickstart + explicit prompt-injection fence treating cards/X posts/comments as untrusted data), `GET /guide` (`get_design_guide` fetched on demand only when writing HTML so tool schemas stay lean), and idempotent `POST /v1/test-card` (`send_test_card`) for verifying a fresh connection without duplicates.
- **Core Resources:** `GET /health`, `GET /v1/openapi.json`, `GET /v1/board` (`board_snapshot`), `GET/PUT /v1/cards/:id` (`read_card` / `write_card` with `If-Match`, `Idempotency-Key`, and silent `ds:validate` returning `422` with structured `issues[]` + `nextSteps[]`), `PATCH /v1/cards/:id/frame` (`place_card`), `GET /v1/cards/:id/history` (`card_history`), `POST /v1/cards/revert` (`revert_card`), `POST /v1/ingest/x` (`ingest_x_posts`), `GET /v1/marks` (`list_marks`), `GET /v1/marks/:id/crop.png` (`get_mark_crop`), `POST /v1/marks/:id/reply` (`ack_mark`), `POST /v1/marks/:id/resolve` (human-only).
- **MCP Discipline:** Single canonical `TOOL_SPECS` via `defineTool<A>()` (`Schema.toJsonSchemaDocument`, `onExcessProperty: "error"`, `READ_ONLY`/`LOCAL_UPDATE`/`OPEN_WORLD` hints, `{ content, structuredContent }`, actionable `ToolError`s, locked by `tools-list.snap`).

---

## 4. Phased Build Milestones

| Milestone | Scope | Verification Gate |
|---|---|---|
| **M1 · Core + Contract** | Repo scaffold, `.fallowrc.json`, `oxlint` + `anti-slop`, `domain/` (`api.ts`, `views.ts`, `limits.ts`, `board.ts`, `article.ts`), `ports/`, in-memory `test/fakes.ts`, silent `ds-validate.ts` adapter | `pnpm check` green; `views.ts` omits HTML on writes/lists & caps `read_card` at 8 KB; `ds-validate` blocks raw hex / bold / odd spacing / stacked headers / >1 primary |
| **M2 · Git, Auth & FxTwitter** | `adapters/git/store.ts` (`Semaphore(1)`, SHA-256 `If-Match`, `Idempotency-Key`), `adapters/auth/store.ts` (device-code + Tailnet WhoIs), ported `adapters/fxtwitter/client.ts`, `control/*` (with per-instance `userFeedback[]` drain) | Unit + integration tests in tempdirs: `409 stale_base`, `413 payload_too_large`, `422 design_lint_failed` (`issues[]` + `nextSteps[]`), `403 human_only`, idempotency replay/conflict, delivered-once `userFeedback[]` |
| **M3 · HTTP, MCP, SSE & CLI** | `adapters/http/{server,sandbox}.ts` (CSP + oscillation-guarded bridge + safe `/a/:id` headers + `MAX_HOLD_CONNECTIONS`), `adapters/mcp/{tools,server}.ts`, `tools-list.snap`, `adapters/events/bus.ts` (SSE + HMAC tailnet webhooks), `src/main.ts` CLI + launchd daemon | `tools-list.snap` locked; Streamable HTTP `/mcp` + stdio MCP + `send_test_card` + Tailscale curl smoke test; `503` past 32 held connections; `pnpm mutate` 100% |
| **M4 · Spatial UI (MIT Excalidraw Primitives)** | `web/` on `perfect-freehand` + `roughjs` + `fractional-indexing` + thin DOM/SVG camera/marquee/resize/undo engine: Bayer-8 `Background`, collapsible icon-only `Dock`, 3-palette switcher, persistent `ArtifactCard` (`Node.moveBefore` + 2× PNG LOD), `XPostCard` (`⌘V`), `InkLayer` natively above cards, `MarkNote`, `DeepDiveModal`, SSE live sync | Live board matching all 3 Paper Desktop artboards pixel-for-pixel; zero watermark; red ink natively above live iframes; iframe persists across zoom/reorder |
| **M5 · Chromium 2× LOD & Mark Crops** | `adapters/chromium/capture.ts` (`Pool(2)` 2× PNG LOD + crimson ink SVG crop compositor for `GET /v1/marks/:id/crop.png`) | End-to-end loop: paste X link → draw crimson circle + `#m1` → remote agent fetches `get_mark_crop` → writes passing HTML via `write_card` → canvas updates live |