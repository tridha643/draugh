# draugh

A local-first infinite canvas where coding agents place live HTML, Markdown, diffs, Mermaid
diagrams, images and X posts as git-versioned cards. You review them with Excalidraw-style
tools: pen, shapes, text, sticky notes, magnetic arrows, and a DOM element picker that pins a
note to one element inside a live card. Your marks flow back to the agent over MCP, HTTP and
SSE, and the agent answers with a new card version in place. One Effect v4 server owns the
`.board/` git store, and HTML cards run in an isolated, CSP-locked sandbox origin.

<table>
  <tr>
    <td width="50%" valign="top">
      <img width="100%" alt="Draugh board in the Cream Peach palette: a Retry Architecture Markdown card with a table, highlighted code and a Mermaid flowchart, connected by a curved arrow to a retry.ts diff card with a butter sticky note #m1 beside it, and a live HTML metrics card below" src="docs/draugh-board.png">
    </td>
    <td width="50%" valign="top">
      <img width="100%" alt="The same board in the Night Indigo palette with the DOM element picker active on the live HTML metrics card, outlining one stat element and labeling its selector" src="docs/draugh-review.png">
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img width="100%" alt="Animated demo: an agent publishes a v1 Markdown card with a Mermaid diagram, the human drops sticky note #m1 saying cap retries at 3 and add jitter, resizes it, draws a rectangle and a magnetic arrow that snaps to the card's ports, then the agent writes v2 over MCP and the card updates live" src="docs/draugh-demo.gif">
    </td>
  </tr>
</table>

Needs Node 24+ and pnpm.

## Quick start

```sh
git clone https://github.com/tridha643/draugh && cd draugh
pnpm install && pnpm web:install
pnpm web:build
pnpm serve            # UI + API on http://127.0.0.1:4242, sandbox on :4243
```

`serve` binds loopback by default and refuses wildcard hosts. To reach the board from other
devices on your tailnet over HTTPS, put both ports behind Tailscale Serve:

```sh
tailscale serve --bg 4242
tailscale serve --bg --https=4243 4243
```

## Agent setup (MCP & HTTP)

Streamable HTTP MCP lives at `POST /mcp`. Agents enroll with a device code that a human
approves, then send the token as a bearer header:

```sh
TOKEN=$(pnpm -s enroll claude@mac --url http://127.0.0.1:4242)   # waits for approval
pnpm auth approve <code>        # the human, in another terminal
claude mcp add --transport http draugh http://127.0.0.1:4242/mcp \
  --header "Authorization: Bearer $TOKEN"
```

For a local agent, `pnpm mcp` runs the same tools over stdio. With `--url` (or `DRAUGH_URL`)
and `--token` (or `DRAUGH_TOKEN`), `draugh mcp` forwards stdio to the running server's `/mcp`
instead, so stdio agents share its live event stream.

`curl -s http://127.0.0.1:4242/setup >> AGENTS.md` gives any agent a setup snippet.
The Claude Code plugin (`/plugin install draugh --marketplace tridha643/draugh`) adds mark notifications,
and `extensions/draugh.js` adds native tools to Pi. See
[docs/connecting-agents.md](docs/connecting-agents.md) for every client.

To push submitted human reviews into agents, use `draugh channel` for Claude Code channels,
MCP `events/poll` (SEP-3415) for Codex and Cursor, or webhooks for Grok Bot and Cursor routines.
See [docs/agent-events.md](docs/agent-events.md).

The 38 tools share one handler contract with the HTTP API:

| Group | Tools |
|---|---|
| Board and cards | `board_snapshot`, `read_card`, `write_card`, `place_card`, `card_history`, `revert_card`, `send_test_card`, `get_design_guide`, `delete_card` |
| Marks and crops | `list_marks`, `wait_for_feedback`, `get_mark_crop`, `ack_mark`, `read_annotations` |
| Agent notes and annotations | `create_note`, `update_note`, `resolve_note`, `add_callout`, `add_highlight` |
| Canvas, edges, forks and viewport | `canvas_draw`, `mutate_canvas`, `connect_cards`, `fork_card`, `focus_viewport` |
| Assets | `upload_asset` |
| Projects and boards | `list_projects`, `create_project`, `create_board`, `settle_board` |
| History, feed, Timeline and palette | `board_history`, `restore_board`, `board_feed`, `read_trace`, `sync_trace`, `set_palette` |
| Webhooks | `register_webhook`, `delete_webhook` |
| X ingest | `ingest_x_posts` |

Every write returns `userFeedback[]`: human marks the agent has not seen yet, delivered once.
The same loop over plain HTTP:

```sh
H="Authorization: Bearer $TOKEN"
curl -s -H "$H" 'http://127.0.0.1:4242/v1/marks?status=open'
curl -s -X PUT -H "$H" -H "If-None-Match: *" -H "Idempotency-Key: plan-v1" \
  -H "content-type: application/json" http://127.0.0.1:4242/v1/cards/plan \
  -d '{"kind":"md","title":"Plan","content":"# Plan","baseVersion":null,"idempotencyKey":"plan-v1"}'
curl -s -X POST -H "$H" -H "content-type: application/json" \
  http://127.0.0.1:4242/v1/marks/m1/reply -d '{"status":"addressed"}'
curl -sN -H "$H" http://127.0.0.1:4242/v1/stream    # SSE
curl -s -H "$H" 'http://127.0.0.1:4242/v1/marks?wait=30'   # long-poll for new marks
curl -s -X POST -H "$H" -H "content-type: image/png" \
  --data-binary @shot.png http://127.0.0.1:4242/v1/assets  # { id, url, contentType, bytes, sha256 }
```

Assets are content-addressed by SHA-256, so identical bytes get the same `/a/<id>` URL. Images,
videos, and SVG, JSON, NDJSON, text, CSV, and PDF files are accepted; non-media files are served
as sandboxed attachments. The workspace keeps up to 512 MiB of assets and evicts unreferenced
ones, least recently served first.

The CLI drives the same loop. Board commands talk to the server when `--url` / `DRAUGH_URL` is
set and open the local board otherwise:

```sh
export DRAUGH_URL=http://127.0.0.1:4242 DRAUGH_TOKEN=$TOKEN
draugh ls                                      # board summary (--board / DRAUGH_BOARD)
generate-plan | draugh put plan - --title Plan # '-' reads stdin
draugh wait --timeout 30                       # block until new marks arrive
draugh watch --compact                         # one line per mark
draugh upload shot.png                         # prints the asset URL
```

`GET /llms.txt` is the agent quickstart, `GET /guide` is the design guide, and
`GET /v1/openapi.json` lists every route. [docs/api-contract.md](docs/api-contract.md) holds the
invariants a schema cannot show.

## Sharing, embedding & hosting

Draugh stays loopback/tailnet-only and fully authenticated by default. Three opt-in seams let you
share a board or run it behind a hosted shell:

| Setting | Env / option | Effect |
|---|---|---|
| Public read | `DESK_PUBLIC_READ=board\|full` · `publicRead` | Anonymous `GET`s become a read-only viewer. `board` opens `/v1/board`, `/v1/cards/:id`, `/a/:id`, `/p/:id`, `/v1/stream`, and `/v1/ws`; `full` opens every `read` route. Writes, admin, and human-only routes stay `401`/`403`. |
| Base path | `DESK_BASE_PATH=/u/tri` · `basePath` | Mounts Draugh below an origin root: incoming paths drop the prefix, and `index.html`, permalinks, redirects, and cookies use it. |
| Auth hook | `authenticate(req) => Caller \| null` | A hosted wrapper resolves its own sessions first; `null` falls through to bearer, `draugh_key` cookie, then WhoIs. |
| Event tap | `onEvent(event, boardId)` on `makeWorkspaceHandlers` | Every board event, for hosts that run their own live transport. |

Public read only helps clients that can reach the server, so pair it with `DESK_TAILNET_ONLY=false`
behind a proxy (keep `DESK_HOST` on loopback). Anyone holding an enrolled token can open
`https://host/?key=<token>` once: Draugh swaps the key for an `HttpOnly; SameSite=Lax` `draugh_key`
cookie and redirects to the same URL without it. The sandbox port (`:4243`) renders any card id it is
asked for, so expose it only when its cards may be public too.

- **Permalinks.** `GET /p/:id` is a standalone page around one card's sandboxed render, with
  OpenGraph and Twitter card tags whose image is `/v1/cards/:id?png=1`.
- **Embedding.** `web/src/embed.tsx` exports `mountViewer(el, host)`, which renders the canvas
  inside a shadow root. See [examples/embed-host](examples/embed-host/).
- **WebSocket feed.** `GET /v1/ws` carries the `/v1/stream` events as JSON text frames, for
  hosts whose edge prefers WebSockets. The web client picks it with `liveTransport: "ws"`.

## Architecture

```mermaid
flowchart TD
  agent["coding agent"] -->|"MCP /mcp · HTTP /v1"| server["Effect v4 server :4242"]
  human["you, in the browser"] -->|"marks, frames, canvas"| server
  server -->|"git commit"| store[".board/ git store"]
  server -->|"card bytes"| sandbox["CSP sandbox :4243 /s/:id"]
  server -->|"SSE /v1/stream · WS /v1/ws"| canvas["browser canvas"]
  sandbox -->|"iframe, allow-scripts only"| canvas
  canvas --> human
```

- **Git is the persistence layer.** Each card is one file under `.board/cards/`, and every
  write is a commit with a SHA-256 `baseVersion` for optimistic concurrency. Frames, edges,
  marks and canvas shapes live in `.board/board.json`, and the browser flushes pending edits
  with `keepalive` requests on `pagehide`, so a reload or a hard restart loses nothing.
- **HTML runs in an isolated origin.** `/s/:id` on `:4243` serves each card inside
  `sandbox="allow-scripts"` with an explicit CSP and Sideshow's CDN allowlist (`connect-src 'none'`).
  All four live palettes (`light`, `peach`, `black`, `night`) inject Sideshow `--color-*` tokens,
  built-in SVG/form kit classes, optional `issues` / `slides` kits, and `--desk-*` roles, updating
  live without reloading.
- **One rendering stack, one typeface.** Markdown cards render server-side through
  `@pierre/words`, code through `@pierre/highlights`, Mermaid fences through `pele`, and
  diffs through `@pierre/diffs`, all in Instrument Sans.
- **Sideshow design guide, zero lint gate.** `GET /guide` and `get_design_guide` serve the
  Sideshow authoring guide extended with Draugh's card budget, tree-only layout, Excalidraw
  canvas drawing, and red-pen feedback loop—without blocking card writes.

## Layout

| Path | What |
|---|---|
| `src/domain` | schemas, the handler contract, wire views, limits, env |
| `src/ports` | interfaces for the git store, events, auth, capture, hydrator, workspace |
| `src/control` | card, mark, canvas, ingest and auth use cases |
| `src/adapters` | `node:http` server and sandbox, MCP, git, events, Chromium capture, FxTwitter |
| `web/src` | React canvas: engine, primitives, dock, Deep Dive, `embed.tsx` (`mountViewer`) |
| `examples/embed-host` | minimal host page that mounts the canvas with `mountViewer` |
| `skills/`, `plugin/`, `extensions/` | agent skill, Claude Code plugin, Pi extension |
| `docs/` | API contract, connecting agents, agent events, README media |

## Develop

```sh
pnpm check            # tsgo, oxlint, oxfmt, fallow + architecture, vitest
pnpm --dir web test   # canvas engine tests
pnpm web:check        # web typecheck + production build (web/dist + web/dist-embed)
pnpm mutate           # 100% mutation score on changed src/
```

Tests use temp boards and never touch `.board/`. Agents working on this repo should read
[AGENTS.md](AGENTS.md).
