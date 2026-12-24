# Agent events: Claude Code, MCP events, and routine webhooks

| Agent | Path | Delivery |
|---|---|---|
| Claude Code | [Plugin](connecting-agents.md#claude-code-plugin) (best) or MCP events | Into the running session |
| T3 Code | [`connect_thread`](#t3-code) | Wakes the thread |
| Codex, Cursor, any MCP client | MCP `events/list` + `events/poll` (SEP-3415) | Poll with a cursor |
| Grok Bot / Cursor routines, receivers | `POST /v1/webhooks` or MCP `events/subscribe` | Signed HTTPS webhook |

Each review goes to one receiver per board: its connected T3 Code thread, or else the last session to change
the board through the plugin or subscribe with MCP events. `draugh watch --marks` only hears boards
nobody else is following. When a session stops asking for a minute, the next one takes over with any review it never
got. Webhooks always get their own copy.

## Event catalog

Drawing and editing stay silent. **Send to agent** (`POST /v1/feedback/submit`),
a note's **Send** icon, or a confirmed card prompt emits one `review.submitted` batch.

| MCP event name | Webhook event | Fires when |
|---|---|---|
| `draugh.review.submitted` | `review.submitted` | **Recommended default.** A human submitted a review |
| `draugh.mark.created` | `mark.created` | Raw draft event: a human drew a red-pen mark or left a sticky note |
| `draugh.mark.updated` | `mark.updated` | Raw draft event: a human edited a mark's note, tone, anchor, or target |
| `draugh.mark.resolved` | `mark.resolved` | A human resolved a mark |
| `draugh.card.written` | `card.written` | A card was created, revised, or reverted |
| `draugh.board.updated` | `board.updated` | A card was placed or deleted, or the canvas, edges, palette, or history changed |

Every event names its board, `seq`, author (`instance`, `authorKind`), `cardId`, `markId`, and a one-line
`summary`. Polled mark and card events also carry the mark's text, status, and picked element, and
the card's title and kind, so an agent can act without another fetch.

## T3 Code

Turn on T3 Connect, sign in to Draugh over MCP and ask the agent to connect its thread. It makes a T3
webhook task, then calls `connect_thread`. Draugh posts reviews to the last thread connected, awake or
asleep, not the Claude Code plugin. This needs HTTPS to `relay.t3.codes` and retries failures.
Revoking the agent or deleting the T3 task disconnects it.

Without T3 Connect, share a private `DRAUGH_RELAY_DIR` across the daemon, `draugh t3-relay` and
`draugh t3-mcp`, with a loopback `DRAUGH_URL` and `DRAUGH_TOKEN`. `/v1/feedback/status?board=ID&seq=N` reports delivery.

## 1. Claude Code

Use one path.

### MCP events (beta)

Add Draugh over MCP, start `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude`, say
"Subscribe to draugh.review.submitted on board main" and approve it. It covers one board and
ends with the session. See the [requirements](https://code.claude.com/docs/en/mcp#mcp-events).

## 2. Codex, Cursor, and other MCP clients (SEP-3415 events)

Draugh's MCP server advertises the `io.modelcontextprotocol/events` extension under
`capabilities.extensions` (and `capabilities.experimental` for older clients), on protocol `2026-07-28` and older ones. It answers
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
  -d '{"jsonrpc":"2.0","id":1,"method":"events/poll","params":{"name":"draugh.review.submitted","cursor":null}}'
# {"result":{"resultType":"complete","events":[],"cursor":"41","truncated":false,"hasMore":false,"nextPollMs":5000}}
```

Pass the returned `cursor` on the next poll. Optional fields:

- `arguments.boardId` and `arguments.cardId` filter by board and any reviewed card.
- `maxEvents` (default and most 50) caps the batch. `hasMore: true` means poll again at once.
- `maxAgeMs` skips older events.

Review polls scan durable history. `truncated: true` flags a `maxAgeMs` cutoff or, for other events,
a gap beyond the last 1,000 events.

A Codex loop that wakes an agent on **Send to agent**:

```sh
cursor=null
while true; do
  out=$(curl -s http://127.0.0.1:4242/mcp -H "Authorization: Bearer $DRAUGH_TOKEN" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"events/poll\",\"params\":{\"name\":\"draugh.review.submitted\",\"cursor\":$cursor}}")
  cursor=$(jq '.result.cursor' <<<"$out")
  if [ "$(jq '.result.events | length' <<<"$out")" -gt 0 ]; then
    codex exec "Submitted Draugh review: $(jq -c '.result.events' <<<"$out"). Read each mark, revise the card, then ack_mark."
  fi
  sleep 5
done
```

## 3. Webhooks for Grok Bot and Cursor routines

Webhook destinations default to loopback and the tailnet. To deliver to an external routine endpoint,
allowlist its host name. Only `https` URLs pass, never IP literals:

```sh
DESK_WEBHOOK_ALLOWED_HOSTS=api.example-routines.com,hooks.cursor.example draugh serve
```

### Routine trigger (`POST /v1/webhooks`)

Use the routine's trigger URL and key. `format: "grok-routine"` posts a compact trigger body, and
`bearerToken` is sent as `Authorization: Bearer <token>`:

```sh
curl -s http://127.0.0.1:4242/v1/webhooks -H "Authorization: Bearer $DRAUGH_TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://api.example-routines.com/trigger/abc","events":["review.submitted"],
       "format":"grok-routine","bearerToken":"<routine key>"}'
```

Each delivery body:

```json
{ "event": "review.submitted", "boardId": "main", "cardId": "plan", "markId": "m1", "markIds": ["m1", "m2"],
  "summary": "tri@mac submitted 2 marks (m1, m2) on card plan (board main)", "payload": { "seq": 42, "type": "review.submitted", "...": "..." } }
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

- Webhook delivery starts from now. Use `events/poll` to catch up.
- Each event is posted once, with a 5-second timeout and no retries.
- Push delivery (`events/stream`) is not offered.
