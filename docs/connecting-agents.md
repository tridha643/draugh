# Connecting agents

Run the [installer](../README.md#install-and-start) and start the server first. To inspect the setup snippet for your own AGENTS.md or CLAUDE.md, run `draugh setup --url http://127.0.0.1:4242`. MCP clients already receive instructions during initialization.

## Get a token

Agents authenticate with a bearer token from a device-code enrollment that a human approves:

```sh
export PATH="$HOME/.local/bin:$PATH"  # archive install
export DRAUGH_URL=http://127.0.0.1:4242
export DRAUGH_TOKEN=$(draugh enroll claude@mac)     # waits for approval

# The human runs this in another terminal
"$HOME/.local/bin/draugh" auth approve YOUR_CODE --url http://127.0.0.1:4242
```

`enroll` takes `--url` or `DRAUGH_URL`, and `--scopes read,write,ingest` to request more than the default
`read,write`. A token is shown once. `draugh auth list` and `draugh auth revoke <name@label>` manage grants.

CLI, Pi and Claude monitor settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `DRAUGH_URL` | Server origin | CLI uses local storage, others use `http://127.0.0.1:4242` |
| `DRAUGH_TOKEN` | Bearer token from `draugh enroll` | none (loopback only) |
| `DRAUGH_EXE_DEV_TOKEN` | [exe.dev VM token](deploying.md#3-exedev-vm) | none |
| `DRAUGH_BOARD` | Board | `main`, all Boards for monitor |

## Claude Code plugin

The plugin bundles the MCP server, the Draugh skill, and a background monitor that turns each
**Send to agent** review into a notification, so feedback arrives without polling:

```text
/plugin marketplace add tridha643/draugh
/plugin install draugh@draugh
```

On install it asks for your **Draugh URL** and **Draugh token**; the MCP server connects to
`<Draugh URL>/mcp` with them.

The monitor runs `draugh watch --marks`, using PATH or the installer’s bin directory. The monitor reads these variables from the launch environment independently of plugin settings. A Draugh on this machine's loopback needs none of them. The monitor
follows every board (or only `DRAUGH_BOARD`) and reconnects when Draugh restarts. The plugin lives in
[`../plugin/`](../plugin/).

Without the plugin, install the skill alone:

```sh
mkdir -p ~/.claude/skills
cp -R skills/draugh ~/.claude/skills/
```

## Pi extension

[`extensions/draugh.js`](../extensions/draugh.js) adds native `draugh_*` tools to the Pi coding agent, with
the active board in the status bar:

```sh
pi -e /path/to/draugh/extensions/draugh.js       # one run
pi install /path/to/draugh                        # every run
```

It talks to the HTTP API with the variables above. Two things differ from MCP:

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

With DRAUGH_URL set, stdio forwards to the running server. Otherwise use the same Postgres database and absolute `DESK_BOARD_DIR` as `draugh serve`. For thread-specific delivery use [the T3 relay](agent-events.md#t3-code).

## Tailscale

Allow only the required full login names in `DESK_TAILSCALE_LOGINS`. For Tailscale Serve, keep Draugh on loopback and set `DESK_TAILSCALE_SERVE=1` before launching. Serve the API on HTTPS and the sandbox on a separate HTTPS origin. Local tools in this mode also need a bearer token.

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
