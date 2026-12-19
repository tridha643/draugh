# Deploying Draugh

Draugh supports three private-by-default deployment paths:

1. **Tailscale (Tailnet)** — runs the full Node + Postgres/Kyber server on your own machine or server, exposed over HTTPS only to your Tailscale tailnet.
2. **Cloudflare (Workers + SQLite Durable Objects + R2)** — runs an independent, always-on edge deployment on Cloudflare's free tier without keeping your laptop online.
3. **exe.dev (VM)** — runs the full Node + Postgres/Kyber server on an [exe.dev](https://exe.dev) VM behind its HTTPS login.

---

## 1. Tailscale (Private Tailnet)

Use Tailscale Serve when you want the full local Draugh stack (Postgres/Kyber, Chromium PNG captures, X post hydration, local CLI) reachable from your laptop, phone, and remote agents over your private tailnet.

### Prerequisites

- Node 24+, pnpm, Docker (for Postgres/Kyber), and [Tailscale](https://tailscale.com/) signed in on the host machine.
- Build the web UI once: `pnpm install && pnpm web:install && pnpm web:build`.

### Start Draugh behind Tailscale Serve

Keep Draugh bound to loopback (`127.0.0.1`) and let Tailscale Serve terminate HTTPS and inject identity headers:

```sh
export DESK_HOST=127.0.0.1
export DESK_PORT=4242
export DESK_SANDBOX_PORT=4243
export DESK_TAILNET_ONLY=true
export DESK_TAILSCALE_SERVE=true
export DESK_TAILSCALE_LOGINS="you@example.com"   # comma-separated Tailscale logins allowed human access

pnpm serve
```

Expose both the main app (`:4242`) and the isolated HTML card sandbox (`:4243`) on your tailnet (never use `tailscale funnel` unless you explicitly want public internet exposure):

```sh
tailscale serve --bg 4242
tailscale serve --bg --https=4243 4243
```

Open `https://<your-host>.<your-tailnet>.ts.net` from any device on your tailnet.

### Run as a background daemon (macOS)

```sh
npm link
draugh daemon install
draugh daemon status
```

### Connect remote agents on your tailnet

```sh
export DRAUGH_URL="https://<your-host>.<your-tailnet>.ts.net"
export DRAUGH_TOKEN="$(draugh enroll claude@vps --url "$DRAUGH_URL")"
# Approve on the host:
draugh auth approve <code>

claude mcp add --transport http draugh "$DRAUGH_URL/mcp" --header "Authorization: Bearer $DRAUGH_TOKEN"
```

### Tailscale security checklist

- Always set `DESK_TAILSCALE_LOGINS` to your exact Tailscale login(s) before enabling `DESK_TAILSCALE_SERVE=true`.
- Keep `DESK_HOST=127.0.0.1` (never bind `0.0.0.0`).
- Keep `DESK_PUBLIC_READ=off` (default) unless you intentionally want read-only public viewing.
- Use `tailscale serve` (tailnet-only), not `tailscale funnel` (public internet).

---

## 2. Cloudflare (Free Tier: Workers + SQLite Durable Objects + R2)

Use the dedicated Cloudflare backend in [scripts/cloudflare/](../scripts/cloudflare/README.md) when you want an always-on, private Draugh workspace hosted at the edge on Cloudflare's free plan.

### Architecture & Free-Tier Guardrails

- **Web UI (`web/dist`):** Cloudflare Workers Static Assets (`ASSETS`).
- **Workspace, boards, history, marks, auth, live sync:** One SQLite-backed Durable Object (`DraughWorkspaceDO`) with Hibernatable WebSockets (`/v1/ws`, zero idle CPU/duration).
- **Uploaded assets (`/a/:id`):** Cloudflare R2 (`draugh-assets`) with automatic LRU eviction capped by `CF_ASSET_BUDGET_BYTES` (default `512 MiB`, hard-clamped to `<= 8 GiB` to stay safely below R2's 10 GB free-tier storage limit).

### Security Defaults (Owner-Only)

- `DESK_PUBLIC_READ="off"` blocks **every** unauthenticated request to `/`, static UI assets, `/v1/*`, `/health`, `/mcp`, `/a/*`, `/p/*`, and `/s/*` (without a short-lived HMAC `?rt=` token) with `401 Unauthorized`, `X-Robots-Tag: noindex, nofollow`, and `Referrer-Policy: no-referrer`.
- `CF_ALLOW_ENROLLMENT="false"` disables unauthenticated `/auth/enroll` on the public internet.
- `DRAUGH_OWNER_TOKEN` is stored exclusively as a Cloudflare Worker Secret (never committed to git or `wrangler.jsonc`).

### Step-by-Step Deployment

1. **Enable R2 once** in the Cloudflare Dashboard (R2 Object Storage -> Activate).
2. **Build the web UI:**
   ```sh
   pnpm install && pnpm web:install && pnpm web:build
   ```
3. **Create the R2 bucket:**
   ```sh
   pnpm dlx wrangler r2 bucket create draugh-assets
   ```
4. **Deploy the Worker:**
   ```sh
   pnpm cloudflare:deploy
   ```
5. **Generate and upload a strong owner secret:**
   ```sh
   OWNER_TOKEN="drg_own_$(openssl rand -hex 32)"
   printf '%s' "$OWNER_TOKEN" | pnpm dlx wrangler secret put DRAUGH_OWNER_TOKEN -c scripts/cloudflare/wrangler.jsonc
   ```
6. **Sign in once in your browser:**
   Open `https://<your-worker>.workers.dev/?key=$OWNER_TOKEN`. The Worker verifies the secret using constant-time comparison, sets a 30-day `HttpOnly; Secure; SameSite=Lax` `draugh_key` session cookie, and redirects to `/` with `?key=` stripped.
7. **Connect your coding agent over Streamable HTTP MCP:**
   ```sh
   claude mcp add --transport http draugh-cf "https://<your-worker>.workers.dev/mcp" \
     --header "Authorization: Bearer $OWNER_TOKEN"
   ```

### Local Cloudflare development & testing

```sh
pnpm cloudflare:test
pnpm cloudflare:dev --var DRAUGH_OWNER_TOKEN:local-dev-secret
```

See [scripts/cloudflare/README.md](../scripts/cloudflare/README.md) for full configuration details.

---

## 3. exe.dev (VM)

exe.dev signs visitors in and forwards their verified address as `X-ExeDev-Email`. On the VM, install Draugh and start Postgres (the default image has Docker):

```sh
curl -fsSL https://raw.githubusercontent.com/tridha643/draugh/main/scripts/install.sh | sh
~/.local/bin/draugh kyber
```

Create `/etc/systemd/system/draugh.service`, with your exe.dev account's email:

```ini
[Unit]
Description=Draugh
Requires=docker.service
After=docker.service

[Service]
User=exedev
Environment=DESK_PORT=8000
Environment=DESK_BOARD_DIR=/home/exedev/draugh-data/board
Environment=DESK_EXE_DEV_EMAILS=you@example.com
ExecStart=/home/exedev/.local/bin/draugh serve
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now draugh
```

Open `https://<vm>.exe.xyz`. exe.dev serves port 8000 there by default. Cards load from that address too, as exe.dev signs visitors in per port.

- Keep the VM private, and `DESK_PORT` on the port `ssh exe.dev share show <vm>` reports.
- Only listed emails get in, even if you share the VM. Local tools on it need a bearer token.

### Connect remote agents

An exe.dev VM token gets an agent past exe.dev's login. It can also approve agents as you, so keep it private.

```sh
ssh exe.dev ssh-key generate-api-key --vm=<vm> --label=draugh --exp=365d
export DRAUGH_URL=https://<vm>.exe.xyz DRAUGH_EXE_DEV_TOKEN=<that token>
export DRAUGH_TOKEN=$(draugh enroll claude@mac)
# Meanwhile, in a second terminal with the same DRAUGH_* values:
draugh auth approve <code> --url "$DRAUGH_URL"
```

The CLI, Pi extension and Claude Code monitor read all three. The Claude Code plugin asks for them on install. Other MCP clients send `X-Exedev-Authorization: Bearer <exe.dev token>` and `Authorization: Bearer <draugh token>`. Without the Draugh token they act as you.
