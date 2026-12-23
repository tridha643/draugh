# Draugh API Performance Report (`PERF.md`)

Optimization log for Draugh's HTTP API (`src/adapters/http/route-table.ts`) and isolated sandbox server (`src/adapters/http/sandbox.ts`), running on Node `v26.15.1`, Effect `4.0.0-rc.112`, `postgres` `3.4.7`, and PostgreSQL 18 + Kyber (`ghcr.io/reylosql/kyber:18`).

All measurements use a production web bundle (`pnpm web:build`), a temporary isolated Kyber Postgres instance (never live `.board/` data), realistic seeded data (3 projects, 8 active boards + 1 settled board, 128 cards across 7 card kinds with multi-revision history, 128 marks with strokes/shapes/replies/resolutions, 160 canvas shapes, 32 frames, 48 agent primitives, and 800 trace steps), and k6 `constant-arrival-rate` at **3,500 req/s for 15s** (52,500 measured requests per run after a 3s warmup at 1,000 req/s) rotating across all boards, cards, palettes, query filters, and two distinct bearer identities (`agent-rw@perf` and `agent-ro@perf`).

A **140-case contract lock** (`scripts/perf/contract.mjs`) — covering every hot endpoint as RW agent, RO agent, human, unauthenticated (`401`), invalid token (`401`), bad inputs (`400`/`404`), conditional `ETag`/`304`, gzip parity, and sandbox `/s/:id` renders — was recorded once before touching product code and passed **idle and concurrently under load** on every kept change.

---

## Baseline Noise Floor (3,500 req/s, 15s)

Two consecutive runs on unmodified code established the baseline and run-to-run noise floor:

- **Baseline Run 1**: overall p50 `0.81 ms`, p95 `8.18 ms`, **p99 `19.39 ms`**, max `72.34 ms`, dropped `76`, err `0.00%`
- **Baseline Run 2**: overall p50 `0.68 ms`, p95 `5.66 ms`, **p99 `16.41 ms`**, max `53.63 ms`, dropped `25`, err `0.00%`
- **Baseline 2-run mean**: overall p50 `0.75 ms`, p95 `6.92 ms`, **p99 `17.90 ms`**
- **Measured noise floor**: `2.98 ms` (`16.6%` on overall p99)

---

## Before vs After (2-Run Mean at 3,500 req/s, 15s)

| Endpoint | Before p50 (ms) | After p50 (ms) | Before p95 (ms) | After p95 (ms) | Before p99 (ms) | After p99 (ms) | Best Quiet p99 (ms) | p99 Delta (2-run mean) | Errors |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `GET /v1/workspace` | 1.24 | 0.36 | 10.11 | 2.61 | 26.26 | **8.37** | 4.87 | **-68.1%** | 0.00% |
| `GET /v1/cards/:id/history` | 0.87 | 0.33 | 9.37 | 2.67 | 25.15 | **8.25** | 4.55 | **-67.2%** | 0.00% |
| `GET /s/:id` (sandbox) | 1.87 | 1.03 | 9.19 | 4.47 | 21.87 | **11.89** | 6.12 | **-45.6%** | 0.00% |
| `GET /v1/feed` | 0.90 | 0.36 | 7.03 | 2.51 | 18.61 | **7.85** | 4.37 | **-57.8%** | 0.00% |
| `GET /v1/board?since=` | 0.56 | 0.35 | 6.53 | 2.58 | 17.24 | **7.72** | 4.67 | **-55.2%** | 0.00% |
| `GET /v1/cards/:id` | 0.52 | 0.32 | 5.83 | 2.33 | 16.29 | **8.00** | 4.42 | **-50.9%** | 0.00% |
| `GET /v1/board` | 0.58 | 0.37 | 5.94 | 2.70 | 16.25 | **8.69** | 4.55 | **-46.5%** | 0.00% |
| `GET /v1/annotations` | 0.61 | 0.33 | 6.54 | 2.69 | 15.83 | **10.13** | 4.30 | **-36.0%** | 0.00% |
| `GET /v1/marks` | 0.56 | 0.34 | 6.12 | 2.51 | 15.80 | **9.30** | 3.98 | **-41.1%** | 0.00% |
| `GET /v1/trace` | 0.76 | 0.40 | 6.02 | 2.92 | 15.31 | **9.68** | 4.66 | **-36.8%** | 0.00% |
| `GET /v1/board/history` | 0.53 | 0.33 | 5.99 | 2.29 | 15.24 | **8.09** | 3.98 | **-46.9%** | 0.00% |
| `GET /v1/cards/:id/markdown` | 0.55 | 0.32 | 6.08 | 2.31 | 14.30 | **7.95** | 4.19 | **-44.4%** | 0.00% |
| `GET /auth/me` | 0.22 | 0.13 | 3.17 | 1.13 | 8.42 | **4.47** | 2.69 | **-46.9%** | 0.00% |
| **ALL TOGETHER** | **0.75** | **0.36** | **6.92** | **2.73** | **17.90** | **8.83** | **4.65** | **-50.7%** | **0.00%** |

*Final 2-run noise floor tightened from `2.98 ms` (16.6%) to `0.65 ms` (7.4%: Run 1 `9.15 ms`, Run 2 `8.50 ms`).*

### Server & Database Telemetry (per 18s run: 3s warmup + 15s load)

| Metric | Baseline (est. from trace) | After (2-run mean) | Delta |
|---|---:|---:|---:|
| Postgres `xact_commit` | ~123,235 | **50,927** | **-58.7%** |
| `draugh_boards` index scans | ~120,001 | **42,426** | **-64.6%** |
| `draugh_history` index scans | ~3,217 | **56** | **-98.3%** |
| Node server CPU (`utime+stime`) | ~16,960 ms | **12,695 ms** | **-25.1%** |

---

## Kept Fixes (Predicted vs Actual)

1. **Iteration 2 — Palette-independent sandbox card-body cache + CSP header cache** (`src/adapters/http/sandbox.ts`)
   - **Trace finding**: `RENDER_CACHE_LIMITS` (`128` docs, pinned by `sandbox.test.ts`) thrashed across 128 cards × 4 palettes = 512 combinations, causing `renderDiffCard` (2.7% CPU) and `renderCodeCard` (2.5% CPU) to re-run synchronously on cache misses and block the event loop for all endpoints.
   - **Fix**: Split out a palette-independent LRU `bodies` cache (`256` entries / `8 MiB`) and cached `sandboxCsp` per origin tuple, keeping the existing `128`-doc / `16 MiB` document cache intact.
   - **Predicted**: `/s/:id` p99 `-45%` to `-55%`, overall p99 `17.90 ms -> 10–13 ms`.
   - **Actual**: Overall p99 `17.90 ms -> 13.77 ms` (**-23.1%**), `/s/:id` p99 `21.87 ms -> 17.86 ms` (**-18.3%**), `/v1/workspace` p99 `26.26 ms -> 18.98 ms` (**-27.7%**). CPU profile confirmed `renderDiffCard` and `renderCodeCard` dropped from `5.2% -> 0%` of server CPU.

2. **Iteration 3 — Hash-gated `readTrace` + WeakMap-memoized `TraceView` & pre-serialized `Buffer`** (`src/adapters/kyber/store.ts`, `src/domain/trace.ts`, `src/adapters/http/routes/trace.ts`)
   - **Trace finding**: Every `GET /v1/trace` fetched the entire ~25 KB `trace` JSON column from Postgres and ran `parseTraceContent` / `coerceTraceStep` over 100 steps (`5.9%` of total server CPU).
   - **Fix**: Query `select md5(trace) as hash, case when md5(trace) is distinct from $priorHash then trace end as trace` to skip wire transfer and parsing when unchanged; memoize `traceView` in a `WeakMap<ReadonlyArray<TraceStep>, Map<number, TraceView>>` and pre-serialize to UTF-8 `Buffer` via `sendJsonRaw`.
   - **Predicted**: `/v1/trace` p50 `0.71 ms -> ~0.40 ms`, ~6–10% server CPU drop.
   - **Actual**: `parseTraceContent` dropped from `5.9% -> 0%` of server CPU in the V8 profile, and `/v1/trace` p50 dropped from `0.71 ms -> 0.55 ms` (and to `0.38–0.40 ms` once PG contention lifted).

3. **Iteration 4 — Head-keyed LRU cache for `GET /v1/cards/:id/history`** (`src/adapters/http/routes/cards.ts`)
   - **Trace finding**: Every `GET /v1/cards/:id/history` ran two sequential Postgres queries (`snapshot()` then `SELECT ... FROM draugh_history`) + `JSON.stringify` (`3,217` `draugh_history` index scans per run).
   - **Fix**: Added `cardHistory` LRU (`256` entries / `4 MiB`) keyed by `(boardId, cardId, head, limit)`, returning pre-serialized JSON `Buffer` via `sendJsonRaw` without changing headers or status codes.
   - **Predicted**: `card_history` p50 drops ~40% to match `board_history`; `pgHistoryIdxScans` drops ~99%.
   - **Actual**: `pgHistoryIdxScans` plunged `3,217 -> 56` (**-98.3%**), and `card_history` latency dropped to match `board_history` (`0.33 ms` vs `0.33 ms` p50, `8.25 ms` vs `8.09 ms` p99).

4. **Iteration 5 — Single-round-trip `boardVersions` freshness probe + memoized `WorkspaceView` / `FeedView` `Buffer`s** (`src/ports/workspace.ts`, `src/adapters/kyber/workspace.ts`, `src/control/workspace.ts`, `src/adapters/http/routes/workspace.ts`)
   - **Trace finding**: `GET /v1/workspace` and `GET /v1/feed` each fired 8 separate Postgres `snapshot()` queries in parallel (accounting for 56% of all DB transactions across the entire server) and recomputed `boardSummaryView` / `recentFeed` + `JSON.stringify` every request.
   - **Fix**: Added an optional `boardVersions(ids)` probe (`select board, seq, head from draugh_boards where board = any($keys)`) to validate all warm boards in 1 Postgres round trip (reloading only boards whose `(seq, head)` moved), memoized `WorkspaceView` and `FeedView` by `(registry, boardStates[])` object identity, and pre-serialized responses via `WeakMap` `Buffer`s.
   - **Predicted**: ~50% fewer total Postgres queries, `/v1/workspace` p50 `-70%`, `/v1/feed` p50 `-60%`, overall p99 `-35%` to `-50%`.
   - **Actual**: Postgres transactions fell `123,235 -> 51,905` (**-57.9%**), `draugh_boards` scans fell `120,001 -> 43,143` (**-64.0%**), `/v1/workspace` p99 dropped `26.26 ms -> 5.76 ms` (**-78.1%**), `/v1/feed` p99 dropped `18.61 ms -> 5.91 ms` (**-68.2%**), and overall p99 dropped `13.77 ms -> 6.53 ms` (**-52.6%**).

5. **Iteration 6 — Faster dynamic compression (`Z_BEST_SPEED` gzip / Brotli quality 4) + `crypto.hash` ETag + fast `preferredEncoding`** (`src/adapters/http/http-cache.ts`)
   - **Trace finding**: Micro-benchmarking `/s/:id` showed default level-6 `gzipAsync(34 KB)` took `0.40 ms/op` on the 4-thread libuv pool vs `0.12 ms/op` at `Z_BEST_SPEED` (3.3x faster), making `/s/:id` the slowest endpoint at `9.32 ms` p99.
   - **Fix**: Used `Z_BEST_SPEED` for dynamic gzip, quality `4` for Brotli, Node's one-shot `crypto.hash("sha256", ...)` for `strongEtag`, and exact fast paths for `"gzip"` / `"br"` in `preferredEncoding`.
   - **Predicted**: `/s/:id` p99 `-20%` to `-30%`, overall p99 `-11%` to `-20%`.
   - **Actual**: `/s/:id` p99 dropped `9.32 ms -> 6.17 ms` (**-33.8%**), overall p99 dropped `6.53 ms -> 4.78 ms` (**-26.8%**), server CPU dropped `14,230 ms -> 13,160 ms`, and dropped iterations hit **`0`**.

6. **Iteration 8 — WeakMap-memoized projections & pre-serialized `Buffer`s for `/v1/marks`, `/v1/annotations`, and `/v1/cards/:id/markdown`** (`src/domain/views.ts`, `src/control/marks.ts`, `src/adapters/http/routes/marks.ts`, `src/adapters/http/routes/canvas.ts`, `src/adapters/http/routes/cards.ts`)
   - **Trace finding**: `sendJson` + `writeUtf8String` + `byteLengthUtf8` + GC accounted for ~11%+ of active CPU, led by `listMarks` (3.8%) and `annotations` (2.6%) rebuilding views and re-stringifying JSON on every request.
   - **Fix**: Memoized `listMarks` pages and `annotationsView` projections per immutable `BoardState` (bounded to 32 filter keys per state, automatically GC'd when `BoardState` changes) and cached UTF-8 `Buffer`s for marks, annotations, and card markdown.
   - **Predicted**: ~8–10% server CPU reduction, overall p99 `4.78 ms -> 3.8–4.3 ms`.
   - **Actual**: `/v1/marks` p99 dropped `4.68 ms -> 3.98 ms` (**-15.0%**), `/v1/annotations` p50 dropped `0.37 ms -> 0.32 ms` (**-13.5%**), `/v1/cards/:id/markdown` p95 dropped `1.67 ms -> 1.41 ms` (**-15.6%**), server CPU dropped `13,160 ms -> 12,630 ms`, and overall p99 reached `4.65 ms` (quiet run).

---

## Reverted Experiments (What Failed & Why)

1. **Iteration 1 — Microtask `unnest` batcher on `BoardStore.snapshot()`**
   - **Hypothesis**: Collapse concurrent single-board and multi-board `snapshot()` queries arriving in the same microtask into one `unnest(...) join draugh_boards` round trip.
   - **Result**: Improved `/v1/workspace` p50 (`1.33 -> 0.86 ms`) and `/v1/feed` p50 (`0.95 -> 0.64 ms`), **but regressed overall p99 `17.90 ms -> 24.57 ms`** by coupling fast single-board PK lookups to `unnest` joins and microtask batching. **Reverted** (and replaced by Iteration 5's clean `boardVersions` probe scoped exclusively to multi-board calls).

2. **Iteration 7 — Verified bearer-token & render-token lookup caches + `Effect.runSync` on `verifyBearer`**
   - **Hypothesis**: Eliminate repeated SHA-256 and HMAC-SHA256 verification on `/v1/*` and `/s/:id`.
   - **Result**: Auth hashing was only ~1.3% of total wall CPU (`~170 ms` across 18s), while p99 regressed `4.78 ms -> 7.43 ms` and server CPU stayed flat (`13,160 ms -> 13,230 ms`). **Reverted**.

3. **Iteration 9 — Raising Postgres pool `max` from `10` to `24`**
   - **Hypothesis**: Relieve connection-pool burst queuing.
   - **Result**: Overall p99 regressed **`4.65 ms -> 7.68 ms`** (+65%) and server CPU rose `+12.5%` (`12,630 ms -> 14,210 ms`). Matching Postgres.js's official performance docs, 24 Postgres backends increased context-switching on an 8-core host and fragmented `postgres.js`'s automatic TCP query pipelining over 10 warm sockets. **Reverted**.

4. **Iteration 10 — Pre-split sandbox template strings + per-host `requestParentOrigins` cache**
   - **Hypothesis**: Reduce per-request string allocation on `/s/:id`.
   - **Result**: Saved ~3% server CPU (`12,630 ms -> 12,250 ms`), but did not improve `/s/:id` p99 past the noise floor. **Reverted**.

5. **Iteration 11 — TTL-bounded `boardSince` LRU cache + empty-query `URLSearchParams` guards**
   - **Hypothesis**: Skip HMAC render-token re-signing and `JSON.stringify` on repeated `GET /v1/board?since=` delta polls.
   - **Result**: Lowered max tail (`24.76 ms -> 12.68 ms`), but overall p99 (`5.09 ms` vs `4.65 ms`) and `board_since` p99 (`5.20 ms` vs `4.67 ms`) did not beat the noise floor. **Reverted**.

---

## Implemented DB Migration & Opt-In API Enhancements (100% Backwards-Compatible)

Approved after the initial pass, implemented with zero changes to default responses, headers, status codes, or render quality (all 140 contract-lock cases stay byte-for-byte identical idle and under load):

### 1. Postgres Schema Migration (`src/adapters/kyber/database.ts`, `import.ts`, `store.ts`)
- **`draugh_boards.trace_hash`** (idempotent `ADD COLUMN IF NOT EXISTS` + backfill + `NOT NULL DEFAULT md5('[]')`): `readTrace` compares the indexed/inline `trace_hash` column instead of running `md5(trace)` (eliminating TOAST detoasting on unchanged trace reads), cutting server CPU further to **`12,355 ms`** (`-27.2%` vs baseline) and Postgres commits to **`49,317`** (`-60.0%`) at 3,500 req/s (`p50 = 0.38 ms`, `p95 = 2.69 ms`, `p99 = 9.09 ms`, `0.00%` errors, 140/140 contract cases idle & under load).
- **Covering indexes on `draugh_history`**: `draugh_activity_cover(board, ordinal desc) INCLUDE (sha, author, message, at) WHERE author IS NOT NULL` and `draugh_revisions_cover(board, card, kind, ordinal desc) INCLUDE (sha, rev, version, author, message, at) WHERE card IS NOT NULL AND author IS NOT NULL` turn cold `boardHistory` and `cardHistory` reads into Index-Only Scans without touching wide `state` heap pages.

### 2. Opt-In API Enhancements (`src/domain/projection.ts`, `src/adapters/http/request-params.ts`, `sandbox.ts`, `sandbox-assets.ts`)
- **Batch card fetches**: `GET /v1/cards?ids=a,b,c` fetches up to 50 cards in a single board snapshot, preserving deduplicated order and returning `{ items, missing }` (supports `?raw=1`, `?fields=`, NDJSON, and `publicRead: "board"`).
- **Opt-in field projection (`?fields=...`)**: supported on `/v1/board`, `/v1/cards/:id`, `/v1/cards`, `/v1/workspace`, `/v1/feed`, `/v1/marks`, and `/v1/trace`; validated against compile-time checked wire field sets (`400` on unknown/empty fields). Omitted `?fields=` runs the unmodified cached `Buffer` path.
- **Opt-in keyset pagination (`?cursor=...`)**: supported on `/v1/feed`, `/v1/marks`, and `/v1/trace` (`?cursor=` starts cursor mode, returning `nextCursor: string | null`; responses without `cursor` omit `nextCursor`). For marks, follow `nextCursor` with the same filters until null, then use the final `nextSeq` as `since` for later changes. Without `cursor`, marks sharing the last sequence stay together even if the page exceeds `limit`.
- **Opt-in NDJSON streaming (`?format=ndjson` or `Accept: application/x-ndjson`)**: streams newline-delimited JSON objects on `/v1/cards`, `/v1/feed`, `/v1/marks`, `/v1/trace`, `/v1/board/history`, and `/v1/cards/:id/history`.
- **Opt-in externalized immutable sandbox assets (`/s/:id?assets=external`)**: serves content-hashed bridge JS, palette switcher JS, and HTML/rich/trace/kit CSS from `GET /s/_assets/<file>` (`Cache-Control: public, max-age=31536000, immutable`, `Access-Control-Allow-Origin: *`, `ETag`/`304`, gzip/br) with `#desk-boot` bootstrap JSON and matching CSP, shrinking `/s/:id` HTML by ~75%. Default `/s/:id` stays 100% inline.

---

## Remaining Structural Changes Waiting for Approval

All remaining latency at 3,500 req/s is structural (~49k per-request Postgres validation round trips + single-core Node event loop + 128-doc sandbox cache ceiling):

| Rank | Structural Change | Expected Overall p99 (at 3,500 req/s) | Why It Needs Approval |
|---:|---|---|---|
| 1 | **Kyber push-driven cache invalidation** (`kyber.subscribe` on `draugh_boards` instead of per-read `SELECT` validation) | **~1.5–2.5 ms** (-75% to -85%) | Changes cross-process read-your-writes guarantee to bounded-staleness / push-eventual unless `draugh serve` is declared the sole writer. |
| 2 | **Multi-worker Node cluster / `SO_REUSEPORT` (4 workers)** | **~2.0–3.5 ms** at 3,500 req/s, **3–4× peak RPS** | Single-process in-memory event bus, webhooks, and `HoldGate` cap would need cross-worker fanout (Kyber/Redis pub-sub) or sticky routing. |
| 3 | **HTTP/2 (or HTTP/3 + TLS 1.3 with session resumption) + edge/CDN caching** | **-30% to -50% client p99 over WAN** | Requires edge/reverse-proxy termination and cache-control policy decisions for private vs `publicRead` boards. |
| 4 | **Shared external cache (Redis) & regional read replicas** | **-40% to -70% WAN read latency** | Introduces external infrastructure, multi-region topology, and replication lag trade-offs. |
| 5 | **Raise sandbox `RENDER_CACHE_LIMITS` beyond 128 docs** (or split palette `<style>` injection at the proxy/edge) | **`/s/:id` p99 ~3.5–4.5 ms** (-60% on multi-palette workloads) | Currently pinned to `maxEntries: 128` by unit test (`src/adapters/http/sandbox.test.ts`). |

---

## CI Regression Gate

`pnpm perf ci` boots a temporary Kyber Postgres container, seeds a multi-board workspace, records and verifies the 140-case contract lock under load, and fails the run if any error occurs or overall p99 regresses beyond the configured threshold (ready to wire into `.github/workflows/ci.yml` on `pull_request` and `benchmarks` runs).
