# Connecting agents

Start the [server](../README.md#install-and-start). `draugh setup --url <url>` prints the setup snippet. MCP clients get it.

## Get a token

**OAuth** — Give an MCP client the URL from **Account**, authenticate and approve it. Needs [`DESK_OAUTH_SECRET`](deploying.md#named-tokens-on-all-three-deployments).

**Host integration** — Use Streamable HTTP at `/mcp/enroll` on the private origin or an enabled Worker. Call
`request_access` with `name`, `label`, `host` and optional `requestedScopes` (default `["read"]`).
Show the human the link and code. The host keeps `_meta.enrollmentId` private and calls
`claim_access` with `{enrollmentId}` until approval, denial or expiry. Save `_meta.token` once
in the host’s secret storage for `/mcp`. If the host cannot handle private metadata, use **Account → Agent tokens**.

**Instinct** — In **Account**, create the Instinct token. Save the API base as username and the token
as password in [Instinct Vault](https://app.instinct.com/vault) under Draugh. Enable only **Agent’s computer**. Send only the copied message. Instinct uses the HTTP API directly.

Read is on. Write creates cards and replies. Edit revises existing content.

CLI and Pi settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `DRAUGH_URL` | Server origin | CLI uses local storage, others use `http://127.0.0.1:4242` |
| `DRAUGH_TOKEN` | Agent bearer token | none (loopback only) |
| `DRAUGH_EXE_DEV_TOKEN` | [exe.dev VM token](deploying.md#3-exedev-vm) | none |
| `DRAUGH_BOARD` | Board | `main` |

## Claude Code plugin

The plugin bundles the MCP server, the Draugh skill and a mod. When you click **Send to agent**, the mod
submits the review as the next prompt in the last session that changed that board:

```text
/plugin marketplace add tridha643/draugh
/plugin install draugh@draugh
```

On install it asks for your **Draugh URL** and **Draugh token**; the MCP server connects to
`<Draugh URL>/mcp` with them.

There's nothing to subscribe to or approve, and it works in every permission mode. The mod asks every 2 seconds through the
session's own Draugh connection. It needs Claude Code 2.1.287 or later. In T3 Code,
[connect the thread](agent-events.md#t3-code) instead, so reviews also reach it while it sleeps. The plugin lives in [`../plugin/`](../plugin/).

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

It uses the HTTP API and variables above. Unlike MCP:

- **Local files stay out of context.** `draugh_upload_asset` sends media from a path such as
  `@shot.png` straight to `POST /v1/assets`, and `draugh_write_card` takes a `path` in place of `content`.
- **The active board is sticky.** `draugh_create_board` switches the session to the new board, and
  `/draugh board <id>` or `/draugh reset` changes it. Any tool accepts `boardId`.
- **Reservations need a token.** Without one, Pi is a person and can't claim. Only `draugh_reserve_card`
  lists them.

## Codex, Cursor, and other MCP clients

Draugh speaks stateless Streamable HTTP MCP at `POST /mcp`. Use the bearer header.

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

With DRAUGH_URL set, stdio forwards to the running server. Otherwise use the same Postgres database and absolute `DESK_BOARD_DIR` as `draugh serve`. For T3 Code threads see [T3 Code](agent-events.md#t3-code).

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
