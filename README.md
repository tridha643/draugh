# Draugh

Review an agent’s work on a shared canvas. Put a diff next to a working prototype, pin a note to an element, then click **Send to agent**. The agent can revise the same Card while you watch. Each revision stays in history.

[![Review a Card on the canvas](docs/draugh-demo.gif)](docs/draugh-demo.mp4)

[Review walkthrough](docs/draugh-demo.mp4) · [Live controls and GitHub Projections](docs/draugh-props.mp4) · [Workspace and history](docs/draugh-workspace.mp4)

## Install and start

Use Node.js 24+, pnpm and Docker. On macOS or Linux, the installer downloads a source archive and builds the app in a new directory. It leaves your shell profile alone. Set `DRAUGH_INSTALL_DIR` to choose another destination.

```sh
curl -fsSL https://raw.githubusercontent.com/tridha643/draugh/main/scripts/install.sh | sh
cd "$HOME/.local/share/draugh"
export PATH="$PWD/bin:$PATH"
pnpm kyber
draugh serve
```

Open [the Board](http://127.0.0.1:4242). Keep the server running. The UI and API use port 4242 and the HTML sandbox uses 4243. With an existing Kyber database, set `DESK_DATABASE_URL` and skip `pnpm kyber`.

In a second terminal, publish your first Card.

```sh
export PATH="$HOME/.local/share/draugh/bin:$PATH"
export DRAUGH_URL=http://127.0.0.1:4242
curl -fsS "$DRAUGH_URL/health"
printf '# Review plan\nCheck the dependency change.' | draugh put plan - --kind md --title Plan
```

## Connect an agent

Follow [agent setup](docs/connecting-agents.md) for enrollment, Claude Code, Codex, Pi or plain HTTP. An agent can ask for `board_snapshot`, read `get_design_guide` and publish with `write_card`.

For automatic delivery in T3, run the [stdio bridge and relay](docs/agent-events.md#t3-code) with the same private `DRAUGH_RELAY_DIR` as the daemon. A saved review has reached the Board. **Accepted by T3** means the host took the message. **Read by agent** means the owning thread fetched that submission. An agent acknowledges individual Marks separately. Only a human resolves a human Mark.

## Adjust a Card

Select an HTML Card that declares controls. Drag a slider, toggle a setting or choose an option to preview a change. **Apply** saves a revision. **Cancel** restores the saved view. **Reset** previews the author’s defaults. Use **Inspect element** to pin a note to the current view.

To author controls, include a declaration and listen for the values in the sandbox.

```html
<script type="application/json" id="draugh-props">
{"controls":[{"key":"size","type":"range","label":"Size","min":12,"max":48,"default":24}]}
</script>
<p data-draugh-target="headline">A live headline</p>
<script>
  addEventListener("draugh:props", event => {
    document.querySelector("p").style.fontSize = event.detail.size + "px"
  })
</script>
```

## Review GitHub Next Projections

Install the [Projections CLI](https://github.com/githubnext/projections/releases/tag/v0.7.0) as `projections` or set `PROJECTIONS_BIN` to its absolute path. Run either command from the Draugh install directory. Replace the example paths with your repository or a saved comparison.

```sh
pnpm projections --board main --card deps --repo /path/to/project \
  --projection workspace-dependencies --before HEAD --after working-tree --watch

pnpm projections --board main --card snapshot --file /path/to/comparison.json
```

The watcher uses the local CLI over stdio. Each side shows up to 180 rows, with changes first. It refreshes one Card as files change and keeps the last good view if extraction fails. It runs without `--trust`. The Board stores the full JSON as a workspace asset (16 MiB limit). Its path is in the Card’s embedded projection data. Review the contents before sharing. GitHub comments and approvals stay on GitHub.

## Reference

<details>
<summary>MCP tools</summary>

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

Every write returns its result. Check `userFeedback[]` for unseen human Marks, including drafts. A submitted review names its Board and Mark IDs.

</details>

- [API contract](docs/api-contract.md) · [Delivery and webhooks](docs/agent-events.md) · [Architecture](docs/how-draugh-works.html)
- A running server exposes `/guide`, `/setup`, `/llms.txt` and `/v1/openapi.json`.
- Keep both ports on loopback. For remote users, set `DESK_TAILSCALE_LOGINS` and follow [Tailscale setup](docs/connecting-agents.md). Enable `DESK_TAILSCALE_SERVE` only behind trusted Tailscale Serve.
- [Embed the viewer](examples/embed-host/) or link directly to a Card at `/p/:id`.

## Hosting

Use the [deployment guide](docs/deploying.md) for Linux, reverse proxies and authentication. The [Cloudflare deployment](scripts/cloudflare/README.md) runs on Workers with SQLite Durable Objects and R2. The local T3 relay and Kyber review replay require the Node server.

## Upgrade from Git storage

Stop older writers. Back up Postgres, assets, auth and cursors. Keep the same absolute `DESK_BOARD_DIR`, then run `pnpm kyber` and `pnpm migrate`. The importer preserves settled Boards and revision links. Docker keeps the database in the `draugh-kyber` volume and credentials in `data/kyber.url`.

## Develop from a checkout

```sh
pnpm install --frozen-lockfile
pnpm web:install
pnpm web:check
pnpm --dir web test
pnpm check
pnpm mutate --allow-dirty
```

Use `pnpm serve` after building the web app. Tests use temporary Boards and Docker. Read [the working agreements](AGENTS.md) and [domain glossary](CONTEXT.md) before contributing.
