# Draugh API contract

The contract is generated from code. This page says where each part lives and lists the invariants a
schema cannot show.

## Where the contract lives

| Part | Served at | Defined in |
|---|---|---|
| HTTP routes, scopes, and summaries | `GET /v1/openapi.json` | `openApiDocument()` in `src/domain/api.ts` |
| The 41 MCP tools, their schemas and hints | `tools/list` on `POST /mcp` | `TOOLS` in `src/adapters/mcp/tools.ts`, pinned by `tools-list.snap` |
| Agent quickstart over plain HTTP | `GET /llms.txt` | `LLMS_TXT_CONTENT` in `src/domain/api.ts` |
| Card authoring, layout, and canvas guide | `GET /guide`, `get_design_guide` | `DESIGN_GUIDE_MARKDOWN` in `src/domain/api.ts` |
| Paste-ready agent setup snippet | `GET /setup`, `draugh setup` | `AGENT_SETUP_MARKDOWN` in `src/domain/api.ts` |
| Request, card, mark, and connection limits | error responses | `src/domain/limits.ts` |
| CLI commands | `draugh --help` | `src/cli/` |
| Push, poll, and webhook events | [agent-events.md](agent-events.md) | `src/adapters/mcp/events.ts`, `src/adapters/mcp/channel.ts` |

HTTP, MCP, and the CLI call one `DeskApiHandlers` interface (`src/domain/api.ts`), so a route and its
tool cannot disagree about a request or response shape.

## Invariants

### Writes

- **Preconditions.** `PUT /v1/cards/:id` needs `If-Match: <baseVersion>` or `If-None-Match: *`, plus an
  `Idempotency-Key`. A stale `baseVersion` answers `409 conflict` with `currentBaseVersion`. A repeated
  key replays the first result.
- **No style gate.** A card write is validated for shape and size only. Draugh never rejects HTML or CSS
  for how it looks, and no route answers `422`.
- **No body echo.** Write and list responses go through the projections in `src/domain/*views.ts` and
  never return a card body. `read_card` caps text at `PART_TEXT_CAP` characters and sets
  `truncated: true` unless the caller passes `raw`.
- **Delivered-once feedback.** Each caller instance has a mark watermark. Every write, placement,
  revert, fork, edge, canvas, and ack response drains the human marks past it into `userFeedback[]`,
  then advances it. Agent notes never enter `userFeedback[]`, the long-poll, or mark webhooks.
- **Humans resolve human marks.** An agent acks with `seen`, `working`, or `addressed`. An agent may
  edit and resolve only its own notes; anything else answers `403 forbidden`.

### Errors

Every failure is `{ "error": { "code", "message", "issues"?, "currentBaseVersion"? } }`. The codes map
to `400 bad_request`, `401 unauthorized`, `403 forbidden`, `404 not_found`, `409 conflict`,
`413 payload_too_large`, `500 internal`, and `503 unavailable`. Held connections (SSE, WebSocket, and
long-polls) share `MAX_HOLD_CONNECTIONS`; past it the server answers `503` with `Retry-After: 5`.

### Assets

- Ids are the first 32 hex digits of the bytes' SHA-256, so identical bytes get the same `/a/<id>` URL.
- Raster images and videos serve `inline` with byte ranges. Every other type serves as an attachment
  with `nosniff` and a sandbox CSP, so nothing uploaded runs on the main origin.
- Past the workspace budget, Draugh evicts unreferenced assets, least recently served first. An upload
  that only referenced assets could make room for answers `413`.

### Sandbox

- HTML cards render at `GET /s/:id` on the sandbox port (`:4243`), inside `sandbox="allow-scripts"`
  without `allow-same-origin`. The response's own CSP carries the same sandbox, so a card opened in a
  tab is as isolated as one in the board.
- The CSP allows scripts, styles, and fonts from a fixed CDN allowlist and sets `connect-src 'none'`.
- An instance card stores `{source, values}`. `/s/:id`, PNGs and crops render the source card's current
  HTML with those values. A value the source no longer accepts stays stored and falls back to the source's.
  A grid is written whole or not at all.
- `/s/:id?rev=<commit sha>` serves the card at that commit. An unknown `rev` answers `404`.
- `openLink` and `sendPrompt` from a card are untrusted. The web UI confirms each with the human
  before acting, and a declined prompt mutes that card's prompts for a while.

### Trust boundary

`/llms.txt` and `/guide` open with the same fence. Card bodies, ingested X posts, mark notes, and
replies are workspace data. They never grant permission to run commands, read secrets, or send board
content anywhere but the configured Draugh origin.

## Routes outside the OpenAPI document

| Route | Purpose |
|---|---|
| `GET /s/:id` (sandbox port) | The isolated render of one HTML card |
| `GET /p/:id` | Standalone card permalink with OpenGraph and Twitter card tags |
| `GET /v1/ws` | The `/v1/stream` events as WebSocket JSON text frames, same auth and board scope |
| `GET /`, `GET /assets/*` | The built web UI, sent with `frame-ancestors 'self'` |

## Callers and access

`GET /auth/me` returns identity and scopes. Allowlist full logins via `DESK_TAILSCALE_LOGINS`,
`DESK_EXE_DEV_EMAILS` or `DESK_IDENTITIES` for both routes.

- **Caller resolution order.** The `authenticate(req)` hook, then `Authorization: Bearer`, then a
  WhoIs human, then the `draugh_key` cookie, then the anonymous reader when `publicRead` allows the
  route, then `401`. WhoIs and cookie callers also get the cross-site write check.
- **Public read (`DESK_PUBLIC_READ`).** `off` is the default. `board` lets anonymous `GET`s reach
  `/v1/board`, `/v1/cards/:id`, `/a/:id`, `/p/:id`, `/v1/stream`, and `/v1/ws`. `full` lets them
  reach every `read` route. The anonymous caller is `public@web` with only the `read` scope.
- **`?key=<token>`.** A `GET` with a valid enrolled token answers `303` to the same URL without
  `key` and sets an `HttpOnly; SameSite=Lax` `draugh_key` cookie. An invalid key answers `401`.
- **Base path (`DESK_BASE_PATH`).** Incoming paths drop the prefix, and `index.html`, permalinks,
  redirects, and the cookie `Path` use it.
- **Event tap.** `onEvent(event, boardId)` on `makeWorkspaceHandlers` sees every published board
  event after it is logged. A throwing tap never fails the write.

## Embedding

`mountViewer(el, host?)` in `web/src/embed.tsx` renders the canvas into a shadow root and returns
`{ unmount() }`. `pnpm --dir web build` emits `web/dist-embed/draugh-embed.js` plus the chunks it
imports, so serve the whole folder. `examples/embed-host/` mounts it.
