# Deploying Draugh

Tailscale and exe.dev can [share one Board](#use-both-routes-on-one-vm). A Worker hosts its own workspace.
On all three, manage [agent access](connecting-agents.md) in **Account**.

## 1. Tailscale (Private Tailnet)

### Prerequisites

- Node 24+, pnpm, Docker (for Postgres/Kyber), and [Tailscale](https://tailscale.com/) signed in on the host machine.
- Build the web UI once: `pnpm install && pnpm web:install && pnpm web:build`.

### Start Draugh behind Tailscale Serve

Serve supplies HTTPS and the verified login.

```sh
export DESK_HOST=127.0.0.1
export DESK_PORT=4242
export DESK_SANDBOX_PORT=4243
export DESK_TAILNET_ONLY=true
export DESK_TAILSCALE_SERVE=true
export DESK_TAILSCALE_LOGINS="you@example.com"   # comma-separated Tailscale logins allowed human access
export DESK_APPROVE_URL="https://<your-host>.<your-tailnet>.ts.net"

pnpm serve
```

Expose the app and sandbox to your tailnet. Funnel would make them public.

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

Use `https://<your-host>.<your-tailnet>.ts.net/mcp/enroll` for MCP enrollment. Compare the code in Account, choose permissions and approve. Use the resulting bearer at `/mcp`.

Keep the loopback bind, exact login allowlist and `DESK_PUBLIC_READ=off`.

---

## 2. Cloudflare (Free Tier: Workers + SQLite Durable Objects + R2)

[Cloudflare setup](../scripts/cloudflare/README.md) uses Workers Static Assets for the UI, a SQLite Durable Object with hibernating WebSockets for the workspace and R2 for uploads. `CF_ASSET_BUDGET_BYTES` defaults to 512 MiB and caps at 8 GiB.

Keep `DESK_PUBLIC_READ="off"` and `CF_ALLOW_ENROLLMENT="false"` for owner-only access. Store `DRAUGH_OWNER_TOKEN` as a Worker Secret.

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
6. Open the Worker URL and enter the owner key in the browser. **Account → Sign out** clears the session.
7. For MCP enrollment set `CF_ALLOW_ENROLLMENT` to `"true"` and redeploy. Disable it after the client claims its token. Instinct Vault and named tokens work with enrollment disabled.

### Local Cloudflare development & testing

```sh
pnpm cloudflare:test
pnpm cloudflare:dev --var DRAUGH_OWNER_TOKEN:local-dev-secret
```


---

## 3. exe.dev (VM)

exe.dev checks your passkey and sends `X-ExeDev-Email` to Draugh. Each VM checks its own allowlist. Install Draugh and start Postgres on the VM.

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
Environment=DESK_APPROVE_URL=https://<vm>.exe.xyz
ExecStart=/home/exedev/.local/bin/draugh serve
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now draugh
```

Open `https://<vm>.exe.xyz/login` and choose **Sign in with passkey** on exe.dev. Register the passkey with exe.dev once. Cards use the same origin because sessions are per port.

- Keep the VM private, and `DESK_PORT` on the port `ssh exe.dev share show <vm>` reports.
- Only listed emails get in, even if you share the VM. Local tools on it need a bearer token.

### Use both routes on one VM

Replace `DESK_EXE_DEV_EMAILS` under `[Service]` with one mapping per person. Both sites accept the same approval code.

```ini
RuntimeDirectory=draugh
RuntimeDirectoryMode=0700
Environment=DESK_TAILSCALE_SOCKET=/run/draugh/tailscale.sock
Environment='DESK_IDENTITIES=[{"instance":"tri@desk","tailscale":"tri@github","exeDev":"tri@example.org"}]'
```

Reload systemd, restart Draugh, and run `sudo tailscale serve --bg unix:/run/draugh/tailscale.sock`.
Only the private socket trusts Serve. Loopback trusts exe.dev, so restrict shell access. Keep public reads off.

### Agent access on exe.dev

exe.dev runs its own OAuth server on `https://<vm>.exe.xyz`, and its tokens can approve agents as you. So can VM tokens. Keep both from agents. `/mcp` refuses them, so remote agents need the [MCP listener](#remote-agents-on-a-vm). Clients on the VM can enroll at `/mcp/enroll`. Set `DESK_APPROVE_URL` to the human-facing origin.

### Remote agents on a VM

Keep human routes private. Serve scoped HTTP under `/agent` and MCP at `/mcp` with these `[Service]` settings.

```ini
RuntimeDirectory=draugh
RuntimeDirectoryMode=0700
Environment=DESK_MCP_LISTEN=/run/draugh/mcp.sock
Environment=DESK_MCP_URL=https://<host>.<tailnet>.ts.net:8443/mcp
```

Reload systemd, restart Draugh and run `sudo tailscale funnel --bg --https=8443 unix:/run/draugh/mcp.sock`. Never publish the app or Serve socket. Another HTTPS proxy can target a dedicated loopback port set in `DESK_MCP_LISTEN`.

### Named tokens on all three deployments

Open **Account → Agent tokens**. Give each harness a unique identity like `codex@laptop`. Tokens cover this workspace, read-only by default. Rotate or revoke each separately. The two VM routes share grants. A Worker issues its own tokens with enrollment off.

MCP clients with OAuth need only the URL from **Account → Connect with OAuth**. For [Grok Bot](https://docs.grok.com/grok-bot/mcp), add a custom Remote HTTPS connector in Connect apps, then authenticate. All Bots on the account can use that connector. Check the return address, choose a unique identity like `grok@review` and approve. In T3 Code, use a distinct server entry per bot. Check any client with `get_identity`.

OAuth requires a stable random `DESK_OAUTH_SECRET` (32+ characters). A VM also needs `DESK_APPROVE_URL` and the remote listener. On a Worker, store it with `wrangler secret put`. Clients register HTTPS or loopback callbacks and exchange a one-use code via S256 PKCE. OAuth tokens work only on MCP until revoked. An abandoned approval expires. To reconnect under the same name, authenticate again and confirm the replacement.

For Instinct, choose **Account → Create Instinct token**. In Instinct Vault, save a Draugh login with the displayed API base as username and the token as password. Enable only **Agent’s computer**. Send only the copied message. Replace the Vault password after rotation. Never share the VM token.
