# Draugh on Cloudflare (Workers + SQLite Durable Objects + R2)

Self-contained, free-tier Cloudflare deployment for Draugh. It keeps the local Node + Postgres/Kyber server untouched and packages an independent edge backend under `scripts/cloudflare/`.

## Architecture

| Component | Cloudflare service | Free-tier safety |
|---|---|---|
| Web UI (`web/dist`) | Workers Static Assets (`ASSETS`) | Unlimited static asset requests |
| Workspace, boards, history, marks, auth, live WebSockets | Single SQLite-backed Durable Object (`DraughWorkspaceDO`) | 100k DO requests/day, 5 GB SQLite storage, Hibernatable WebSockets (0 idle duration) |
| Uploaded assets (`/a/:id`) | Cloudflare R2 (`ASSETS_BUCKET`) | 10 GB free storage; enforced LRU cap (`CF_ASSET_BUDGET_BYTES`, default 512 MiB, hard max 8 GiB) |
| Sandboxed card frames (`/s/:id`) | Worker-rendered HTML with strict CSP + short-lived HMAC `?rt=` tokens | Same-origin HTTPS without extra ports |

## Security (owner-only by default)

- `DESK_PUBLIC_READ="off"` blocks **every** anonymous request to the UI (`/`), static assets, API (`/v1/*`), `/health`, `/mcp`, `/a/*`, `/p/*`, and `/s/*` (without a valid short-lived `?rt=` render token) with `401 Unauthorized` + `X-Robots-Tag: noindex, nofollow`.
- `CF_ALLOW_ENROLLMENT="false"` disables unauthenticated `/auth/enroll` on the public internet.
- `DRAUGH_OWNER_TOKEN` is stored exclusively as a Cloudflare Worker Secret (`wrangler secret put DRAUGH_OWNER_TOKEN`).
- Opening `https://<worker>.workers.dev/?key=<DRAUGH_OWNER_TOKEN>` trades the key for an `HttpOnly; Secure; SameSite=Lax` `draugh_key` cookie and redirects `302` to `/` with `?key=` stripped.
- Agents (Claude Code, Codex, T3 Code) authenticate over HTTPS with `Authorization: Bearer <token>` against `POST /mcp` or `/v1/*`.

## Commands

```sh
# 1. Build the React web UI (required before deploy)
pnpm web:build

# 2. Run Cloudflare unit & router tests (also included in `pnpm check`)
pnpm cloudflare:test

# 3. Run locally with Miniflare SQLite DO + local R2
pnpm cloudflare:dev --var DRAUGH_OWNER_TOKEN:local-dev-secret

# 4. Provision the R2 bucket once and set your owner secret
pnpm dlx wrangler r2 bucket create draugh-assets
openssl rand -hex 32 | pnpm dlx wrangler secret put DRAUGH_OWNER_TOKEN -c scripts/cloudflare/wrangler.jsonc

# 5. Deploy to Cloudflare Workers
pnpm cloudflare:deploy
```

## Optional settings (`wrangler.jsonc` `vars`)

| Variable | Default | Purpose |
|---|---|---|
| `DESK_PUBLIC_READ` | `"off"` | Keep `"off"` for owner-only access; `"board"` or `"full"` enables anonymous read-only viewing. |
| `CF_ALLOW_ENROLLMENT` | `"false"` | Keep `"false"` to block public `/auth/enroll`; set `"true"` only when enrolling a new agent device code. |
| `CF_ASSET_BUDGET_BYTES` | `"536870912"` (512 MiB) | Total R2 byte budget before oldest assets are LRU-evicted (hard-capped at 8 GiB to stay within R2's 10 GB free allowance). |
