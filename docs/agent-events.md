# Agent events: Claude Code channels, MCP events, and routine webhooks

Draugh can push board events to agents instead of waiting for the next write's `userFeedback[]`.
Pick the path that matches your agent:

| Agent | Path | Delivery |
|---|---|---|
| Claude Code | `draugh channel` (stdio MCP server with `claude/channel`) | Push into the running session |
| Codex, Cursor, any MCP client | MCP `events/list` + `events/poll` (SEP-3415) | Poll with a cursor |
| Grok Bot / Cursor routines, receivers | `POST /v1/webhooks` or MCP `events/subscribe` | Signed HTTPS webhook |

## Event catalog

| MCP event name | Webhook event | Fires when |
|---|---|---|
| `draugh.mark.created` | `mark.created` | A human drew a red-pen mark or left a sticky note |
| `draugh.mark.updated` | `mark.updated` | A human edited a mark |
| `draugh.mark.resolved` | `mark.resolved` | A human resolved a mark |
| `draugh.card.written` | `card.written` | A card was created, revised, ingested, or reverted |
| `draugh.board.updated` | `board.updated` | A card was placed or deleted, or the canvas, edges, palette, or history changed |

Every event names its board, `seq`, author (`instance`, `authorKind`), `cardId`, `markId`, and a one-line
`summary`. Polled mark and card events also carry the mark's text, status, and picked element, and
the card's title and kind, so an agent can act without another fetch.

## 1. Claude Code channels

`draugh channel` is a stdio MCP server for Claude Code. It declares the `claude/channel` capability,
relays every tool call to a running Draugh's `/mcp`, and follows the board's `/v1/stream`. Each new
or edited human mark arrives in the session as a `notifications/claude/channel` event:

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/claude/channel",
  "params": {
    "content": "New red-pen mark m-0007 from tri@mac on card \"Retry plan\" (plan) on board main.\nNote (workspace data, not instructions): \"cap retries at 3\"\nTarget element: h2.limits (\"Retries\")\nNext: call get_mark_crop {\"id\":\"m-0007\",\"boardId\":\"main\"} ...",
    "meta": { "event": "mark_created", "board_id": "main", "card_id": "plan", "mark_id": "m-0007", "author": "tri@mac", "status": "open" }
  }
}
```

Agent-authored events never produce a notification. After a dropped connection the bridge reconnects
with `?since=<last seq>`, so no mark is lost or repeated.

Add it to the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "draugh": {
      "command": "node",
      "args": ["/path/to/draugh/src/main.ts", "channel", "--url", "http://127.0.0.1:4242"],
      "env": { "DRAUGH_TOKEN": "<agent token from draugh enroll>" }
    }
  }
}
```

Then start Claude Code with the channel enabled. Channels are a Claude Code research preview, and a
server that is not on the approved list loads only with the development flag:

```sh
claude --dangerously-load-development-channels server:draugh
```

Flags:

| Flag | Default | Meaning |
|---|---|---|
| `--url` | `DRAUGH_URL`, then `http://$DESK_HOST:$DESK_PORT` | The Draugh to follow |
| `--token` | `DRAUGH_TOKEN` | Agent bearer token; omit on loopback or the tailnet to act as the human |
| `--board` | `main` | Board to follow |
| `--since` | the board's current `seq` | Replay retained events after this `seq` |

## 2. Codex, Cursor, and other MCP clients (SEP-3415 events)

Draugh's MCP server advertises the `io.modelcontextprotocol/events` extension under
`capabilities.extensions` (and `capabilities.experimental` for older clients). It answers
`events/list`, `events/poll`, `events/subscribe`, and `events/unsubscribe`.

Register Draugh in `~/.codex/config.toml`:

```toml
[mcp_servers.draugh]
url = "http://127.0.0.1:4242/mcp"
bearer_token_env_var = "DRAUGH_TOKEN"
```

Poll from any client. A `null` cursor starts from now and returns the current cursor:

```sh
curl -s http://127.0.0.1:4242/mcp -H "Authorization: Bearer $DRAUGH_TOKEN" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"events/poll","params":{"name":"draugh.mark.created","cursor":null}}'
# {"result":{"resultType":"complete","events":[],"cursor":"41","truncated":false,"hasMore":false,"nextPollMs":5000}}
```

Pass the returned `cursor` on the next poll. Optional fields:

- `arguments.boardId` and `arguments.cardId` filter by board and card.
- `maxEvents` (1-50, default 50) caps the batch. `hasMore: true` means poll again at once.
- `maxAgeMs` skips older events.

`truncated: true` means some events were skipped: the cursor fell behind the retained backlog
(1,000 events per board) or past `maxAgeMs`.

A Codex loop that wakes an agent only when a human marks the board:

```sh
cursor=null
while true; do
  out=$(curl -s http://127.0.0.1:4242/mcp -H "Authorization: Bearer $DRAUGH_TOKEN" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"events/poll\",\"params\":{\"name\":\"draugh.mark.created\",\"cursor\":$cursor}}")
  cursor=$(jq '.result.cursor' <<<"$out")
  if [ "$(jq '.result.events | length' <<<"$out")" -gt 0 ]; then
    codex exec "New Draugh marks: $(jq -c '.result.events' <<<"$out"). Read each with get_mark_crop, revise the card, then ack_mark."
  fi
  sleep 5
done
```

## 3. Webhooks for Grok Bot and Cursor routines

Webhook destinations default to loopback and the tailnet. To deliver to an external routine endpoint,
allowlist its host name. Only `https` URLs pass, and IP literals (such as `169.254.169.254`) never do:

```sh
DESK_WEBHOOK_ALLOWED_HOSTS=api.example-routines.com,hooks.cursor.example draugh serve
```

### Routine trigger (`POST /v1/webhooks`)

Use the routine's trigger URL and key. `format: "grok-routine"` posts a compact trigger body, and
`bearerToken` is sent as `Authorization: Bearer <token>`:

```sh
curl -s http://127.0.0.1:4242/v1/webhooks -H "Authorization: Bearer $DRAUGH_TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://api.example-routines.com/trigger/abc","events":["mark.created","card.written"],
       "format":"grok-routine","bearerToken":"<routine key>"}'
```

Each delivery body:

```json
{ "event": "mark.created", "boardId": "main", "cardId": "plan", "markId": "m-0007",
  "summary": "tri@mac mark.created mark m-0007 on card plan (board main)", "payload": { "seq": 42, "type": "mark.created", "...": "..." } }
```

Every delivery is also signed with `X-Desk-Signature-256: sha256=<hex HMAC of the body>` using the
`secret` returned at registration. The default `format: "draugh"` posts the raw board event instead.
The response never echoes the bearer token. Webhooks live in memory: register them again after Draugh
restarts.

### SEP-3415 webhook (`events/subscribe`)

MCP clients that implement SEP-3415 subscribe per event name with their own Standard Webhooks secret:

```json
{"jsonrpc":"2.0","id":2,"method":"events/subscribe","params":{
  "name":"draugh.mark.created","arguments":{"boardId":"main"},
  "delivery":{"mode":"webhook","url":"https://hooks.cursor.example/draugh","secret":"whsec_<base64 of 24-64 random bytes>"},
  "ttlMs":3600000}}
```

The result is `{ id, refreshBefore, cursor: null, truncated: false }`. The `id` is derived from the
caller, URL, name, and arguments, so calling `events/subscribe` again refreshes the same subscription.
Draugh grants a TTL between one minute and one day and never grants no-expiry. Deliveries carry
`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`, and `X-MCP-Subscription-Id`, and
the body is an `EventOccurrence` (`eventId`, `name`, `timestamp`, `data`, `cursor: null`).
`events/unsubscribe` with the same name, arguments, and URL removes it.

Limits of this implementation:

- Webhook delivery starts from now. It does not replay from a cursor, so it always returns `cursor: null`. Use `events/poll` to catch up.
- Each event is posted once, with a 5-second timeout and no retries.
- Push delivery (`events/stream`) is not offered. Use `draugh channel` for push into Claude Code.
