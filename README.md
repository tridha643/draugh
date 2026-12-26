# Draugh

Draugh is a shared canvas for reviewing a coding agent’s work. Put a live HTML prototype next to a diff and pin feedback to a specific element. The agent can revise the same Card while you watch. Your notes and earlier revisions stay on the Board.

[![A reviewer pins a note to “Reserve seat” and sends it. The same button turns green and reads “Reserve for CHF 89”.](docs/draugh-demo.gif)](docs/draugh-demo.mp4)

[Watch the review (16s, MP4)](docs/draugh-demo.mp4) · [Live controls and GitHub Projections](docs/draugh-props.mp4) · [Workspace and history](docs/draugh-workspace.mp4) · [On a phone](docs/draugh-phone.mp4)

## Install and start

Start Docker, then run these commands as your regular user on macOS or glibc Linux (ARM64 or x86-64).

```sh
curl -fsSL https://raw.githubusercontent.com/tridha643/draugh/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
draugh kyber
draugh serve
```

Open [your Board](http://127.0.0.1:4242) and leave the server running. If you already have a Kyber database, set `DESK_DATABASE_URL` and skip Docker and `draugh kyber`.

<details>
<summary>Install paths and prerequisites</summary>

The installer uses Node.js 24+ or downloads and verifies a private copy. It fetches pnpm if needed, builds in `~/.local/share/draugh`, and links the CLI in `~/.local/bin`. Add the PATH line above to your shell profile to keep it across sessions.

The installer refuses to overwrite an existing installation. Set `DRAUGH_INSTALL_DIR` and `DRAUGH_BIN_DIR` to choose different locations.

</details>

## Try a review

In a second terminal, publish a booking Card.

```sh
export PATH="$HOME/.local/bin:$PATH"
export DRAUGH_URL=http://127.0.0.1:4242
draugh put rail-demo - --kind html --title "Seat reservation" <<'HTML'
<main style="padding:32px;font:18px system-ui">
  <h2>Zermatt → St. Moritz</h2>
  <p>Standard · 1 adult · CHF 89</p>
  <button data-draugh-target="reserve" style="font:inherit;padding:12px 24px">Reserve seat</button>
</main>
HTML
```

1. Hover over **Seat reservation**, choose **Inspect element**, and click **Reserve seat**. In the panel, click **Add note**.
2. Write “Show the fare on the button and use rail green.” Click **Send to agent** to submit the review.
3. Run `draugh marks --open --json` in the same terminal to see the note and the element it targets.

The demo uses a scripted API call for the revision. Once you’ve connected your agent, ask it to update `rail-demo` using the open note. Check the result and resolve the note when you’re satisfied.

## Connect an agent

Follow the [setup guide](docs/connecting-agents.md) to enroll Claude Code, Codex, Cursor, Pi, or a plain HTTP client. MCP clients connect to `/mcp`. An agent can start with `board_snapshot`, inspect the feedback with `list_marks`, and update a Card with `write_card`.

In T3 Code, ask the agent to connect its thread and each review wakes it. See [T3 Code](docs/agent-events.md#t3-code). **Review saved** means the Board stored the review. **Accepted by T3** means the host took the message. **Read by agent** means the thread fetched it. Only a human can resolve a human note.

## On a phone

<a href="docs/draugh-phone.mp4"><img src="docs/draugh-phone.gif" width="402" alt="A finger slides from the Shape button to Oval, then from the All tools button to Erase, Lasso and Text. It opens a grid of every tool and picks Highlighter."></a>

Hold a toolbar button with a small corner triangle and slide to switch tools. Tap the last button, **⋮**, to see them all.

When a Card fills the screen, swipe left, right, up or down to move to the next one. Tap the map button to see every Card, or hold it and slide to the Card you want. Zoom out to move the Board freely again.

## More ways to review

<details>
<summary>Adjust a prototype with live controls</summary>

Select an HTML Card that declares controls. Change a value to preview it. **Apply** saves a revision, **Cancel** restores the saved view, and **Reset** previews the author’s defaults. Controls can be sliders, switches, lists or colours.

An agent can place a grid of live instances of that Card with `create_instances`. Each instance keeps only its own values, so a change to the main Card reaches all of them. **Detach** turns an instance into a normal Card.

To add a slider to a Card, declare a control and listen for its value in the sandbox.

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

</details>

<details>
<summary>Review a TLA-ts model or Lean proof as diagrams</summary>

From a checkout, draw a [TLA-ts](https://tla-ts.com) model as a state diagram, a map of what changes what, and its rules. A broken rule shows each step to the bug instead of the state diagram.

```sh
node scripts/tla-card.mjs models/feedback-wait.tla.ts | draugh put feedback-wait - --kind html
```

Pass `--by wait,markExists` to choose what the state diagram shows, or save the choice in `models/views.json`. For a Lean project, `node scripts/lean-card.mjs <lake project>` maps which theorems rely on which, and marks the unfinished and assumed ones.

Pin Marks on the Card. After the next edit, highlight what changed since the earlier Card:

```sh
draugh read feedback-wait --raw > earlier.html
node scripts/tla-card.mjs models/feedback-wait.tla.ts --since earlier.html | draugh put feedback-wait - --kind html
```

</details>

<details>
<summary>Keep a folder of HTML designs on the Board</summary>

```sh
draugh design-sync ./designs --url http://127.0.0.1:4242 --board main
```

Each `.html` file gets its own Card, which updates when you save the page or anything it uses. Pass `--once` to sync and exit. Files never change from the Board.

- **What goes along:** stylesheets, images, videos and fonts inside the folder. Local scripts, frames, audio and SVG sprites don’t load in a Card, so a page that uses them isn’t synced until you inline them. A Card holds up to 2 MiB including its styles, fonts and CSS images.
- **What stays private:** hidden files, `node_modules`, symbolic and hard links, and anything outside the folder are never published. The folder can’t be a link either.
- **What stays on the Board:** a broken or deleted file leaves its last Card. If someone edits or deletes a Card, the next save or `--once` run reports it and leaves the Board alone. Revert the Card to resume. Changes aren’t noticed between syncs.

Card IDs come from the folder’s path and the file name, so moving or renaming either one starts a new Card. A folder can hold up to 50 pages, and one sync at a time.

</details>

<details>
<summary>Watch a GitHub Next Projection</summary>

Install the [Projections CLI](https://github.com/githubnext/projections/releases) 0.12.0 or newer as `projections` or set `PROJECTIONS_BIN`.

```sh
draugh projections --board main --card deps --repo /path/to/project \
  --projection workspace-dependencies --before HEAD --after working-tree --watch

projections compare main --projection prisma-schema --json | \
  draugh projections --board main --card schema --file -
```

The Card holds the projection’s own UI. Double-click to use it. To mark an item, select it, then use **Inspect element**. Custom renderers use a built-in one.

The watcher never runs repository code. For those that do, pipe in `projections compare … --trust --json`. The Board stores the full comparison (16 MiB limit). Review it first. Comments and approvals stay on GitHub.

</details>

## 3D marquee

![Draugh Card snapshots moving along the Arc, Wave and Orbit paths](docs/draugh-marquee.webp)

Card snapshots in [Daniel Petho’s 3D Marquee](https://github.com/danielpetho/3d-path-carousel). This is a concept and isn’t part of the Board.

## Architecture

`draugh serve` runs two local servers. The main server streams Board updates over SSE or WebSocket. The sandbox serves each HTML Card in an isolated iframe.

```mermaid
flowchart TD
  agent["Coding agent"] <-->|"MCP or HTTP"| api["Draugh server · 4242"]
  browser["Browser canvas"] <-->|"Edits and live updates"| api
  browser -->|"Load iframe"| sandbox["Sandbox server · 4243"]
  api <-->|"Writes and Kyber updates"| db[(Postgres)]
  sandbox -->|"Read Card revision"| db
```

[Visual guide to the review loop](docs/how-draugh-works.html)

## Reference

<details>
<summary>MCP tools</summary>

The 44 tools share one handler contract with the HTTP API.

| Group | Tools |
|---|---|
| Board and cards | `board_snapshot`, `read_card`, `inspect_card_layout`, `write_card`, `place_card`, `card_history`, `revert_card`, `send_test_card`, `get_design_guide`, `delete_card` |
| Marks and crops | `list_marks`, `wait_for_feedback`, `connect_thread`, `get_mark_crop`, `ack_mark`, `read_annotations` |
| Agent notes and annotations | `create_note`, `update_note`, `resolve_note`, `add_callout`, `add_highlight` |
| Canvas, edges, forks and viewport | `get_canvas_shot`, `canvas_draw`, `mutate_canvas`, `connect_cards`, `fork_card`, `create_instances`, `focus_viewport` |
| Working beside other agents | `reserve_card` |
| Assets | `upload_asset` |
| Identity, projects and boards | `get_identity`, `list_projects`, `create_project`, `create_board`, `rename_board`, `settle_board` |
| History, feed, Timeline and palette | `board_history`, `restore_board`, `board_feed`, `read_trace`, `sync_trace`, `set_palette` |
| Webhooks | `register_webhook`, `delete_webhook` |

Every write returns a response. Check `userFeedback[]` for unseen human Marks, including drafts. A submitted review names its Board and Mark IDs.

</details>

- [API contract](docs/api-contract.md) · [Events and webhooks](docs/agent-events.md) · [Embed the viewer](examples/embed-host/)
- A running server exposes `/guide`, `/setup`, `/llms.txt`, and `/v1/openapi.json`. Link to a Card at `/p/:id`.

### Hosting and upgrades

Keep both ports on loopback. For remote access, follow the [Tailscale instructions](docs/connecting-agents.md#tailscale) or the [deployment guide](docs/deploying.md). The [Cloudflare deployment](scripts/cloudflare/README.md) uses Workers, SQLite Durable Objects, and R2. T3 Code delivery, Kyber review replay and `reserve_card` require the Node server.

<details>
<summary>Upgrade from Git storage</summary>

Stop older writers. Back up Postgres, assets, auth and cursors. Keep the same absolute `DESK_BOARD_DIR`, then run `pnpm kyber` and `pnpm migrate`. The importer preserves settled Boards and revision links. Docker keeps the database and its password in the `draugh-kyber` volume. `data/kyber.url` is this install's copy of the address.

</details>

## Develop from a checkout

With Node.js 24+, pnpm, and Docker running, build and start the local app.

```sh
pnpm install --frozen-lockfile
pnpm --dir web install --frozen-lockfile
pnpm web:build
pnpm kyber
pnpm serve
```

[GitHub Actions](.github/workflows/ci.yml) runs static checks, Docker-backed tests, TLA models, web tests, and both web builds in parallel. Pull requests also run sharded mutation tests against `main` across parallel runners.

[Working agreements](AGENTS.md) · [Domain glossary](CONTEXT.md)
