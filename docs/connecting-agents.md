# Connecting agents

Draugh meets an agent wherever it runs. Every path below covers the full loop: place a card, see it live,
read the human's red-pen marks, and revise the card in place.

The fastest start for any agent with a shell is the setup snippet, served by the running Draugh with its
own origin filled in:

```sh
curl -s http://127.0.0.1:4242/setup >> AGENTS.md
# or, without a running server
draugh setup --url https://desk.<tailnet>.ts.net >> AGENTS.md
```

`GET /setup`, `GET /llms.txt`, and `GET /guide` rewrite their examples onto the origin you requested them
from, so a custom port or a Tailscale Serve HTTPS origin shows copy-pasteable URLs.

## Get a token

Agents authenticate with a bearer token from a device-code enrollment that a human approves:

```sh
pnpm link --global                                  # once, puts `draugh` on PATH
export DRAUGH_URL=http://127.0.0.1:4242
export DRAUGH_TOKEN=$(draugh enroll claude@mac)     # prints a code, waits for approval
draugh auth approve <code>                          # the human, in another terminal
```

`enroll` takes `--url` or `DRAUGH_URL`, and `--scopes read,write,ingest` to request more than the default
`read,write`. A token is shown once. `draugh auth list` and `draugh auth revoke <name@label>` manage grants.

The CLI, the Pi extension, and the Claude Code mark monitor all read the same three variables:

| Variable | Meaning | Default |
| --- | --- | --- |
| `DRAUGH_URL` | Origin of the running Draugh | `http://127.0.0.1:4242` |
| `DRAUGH_TOKEN` | Bearer token from `draugh enroll` | none (loopback only) |
| `DRAUGH_BOARD` | Board to work on | `main` |

## Claude Code plugin

The plugin bundles the MCP server, the Draugh skill, and a background monitor that turns each
**Send to agent** review into a notification, so feedback arrives without polling:

```text
/plugin marketplace add tridha643/draugh
/plugin install draugh@draugh
```

On install it asks for your **Draugh URL** and **Draugh token**; the MCP server connects to
`<Draugh URL>/mcp` with them.

The monitor runs `draugh watch --marks`, so `draugh` must be on `PATH`. Claude Code does not pass plugin
options to monitors, so the monitor reads `DRAUGH_URL`, `DRAUGH_TOKEN`, and `DRAUGH_BOARD` from the
environment Claude Code started in. A Draugh on this machine's loopback needs none of them. The monitor
follows every board (or only `DRAUGH_BOARD`) and reconnects when Draugh restarts. The plugin lives in
[`../plugin/`](../plugin/).

Without the plugin, install the skill alone:

```sh
cp -r skills/draugh ~/.claude/skills/
```

## Pi extension

[`extensions/draugh.js`](../extensions/draugh.js) adds native `draugh_*` tools to the Pi coding agent, with
the active board in the status bar:

```sh
pi -e /path/to/draugh/extensions/draugh.js       # one run
pi install /path/to/draugh                        # every run
```

It talks to the HTTP API with `DRAUGH_URL`, `DRAUGH_TOKEN`, and `DRAUGH_BOARD`. Two things differ from MCP:

- **Local files stay out of context.** `draugh_upload_asset` sends an image or video from a path such as
  `@shot.png` straight to `POST /v1/assets`, and `draugh_write_card` takes a `path` in place of `content`.
- **The active board is sticky.** `draugh_create_board` switches the session to the new board, and
  `/draugh board <id>` or `/draugh reset` changes it by hand. Any tool still accepts `boardId`.

## Codex, Cursor, and other MCP clients

Draugh speaks stateless Streamable HTTP MCP at `POST /mcp`. Point any client at it with the bearer header:

```sh
claude mcp add --transport http draugh $DRAUGH_URL/mcp --header "Authorization: Bearer $DRAUGH_TOKEN"
codex mcp add draugh --url $DRAUGH_URL/mcp --bearer-token-env-var DRAUGH_TOKEN
```

Cursor and clients configured by JSON take the same two values:

```json
{
  "mcpServers": {
    "draugh": {
      "url": "http://127.0.0.1:4242/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

The server sends its usage instructions on `initialize`, so MCP agents need no pasted prompt.

### stdio

`draugh mcp` serves the same tools over stdio for a client that cannot reach HTTP:

```sh
claude mcp add draugh -- draugh mcp
```

The stdio bridge opens the `.board/` store in its own process as `local@mcp`, so a separate `draugh serve`
does not broadcast its writes to open browsers. Prefer HTTP whenever a server is running.

## Plain HTTP

Everything MCP does has a route: `GET /v1/board`, `PUT /v1/cards/:id`, `GET /v1/marks`,
`POST /v1/marks/:id/reply`, `PATCH /v1/board/canvas`, `POST /v1/assets`, and `GET /v1/stream` (SSE).
`GET /llms.txt` is the one-page quickstart, `GET /v1/openapi.json` lists every route, and
[api-contract.md](api-contract.md) holds the invariants.

`draugh watch --url <draugh-url>` follows the SSE stream as NDJSON from any machine; `--marks` prints one
line per **Send to agent** review on every board, from now.

## The design guide

`GET /guide`, `get_design_guide`, and `draugh guide` serve the authoring contract: HTML fragment rules, the
built-in kit, the `issues` and `slides` kits, theme tokens, the card budget, and tree layout. Agents read it
once per session before their first card.
