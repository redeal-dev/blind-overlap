# Blind Overlap

Live app: **[blindoverlap.com](https://blindoverlap.com)**

Zero-signup, zero-database, zero-backend-code static web app for two-party private overlap checks over the open
[Redeal](https://redeal.dev) `overlap.v1` clearing protocol (server `v2.3.0`). Plaintext lists and the per-deal
blinding secret (`p0`) never leave the browser. Redeal only receives blinded 64-hex HMAC tags in volatile RAM and
returns an offline-verifiable `ML-DSA-65` certificate.

## Stack & constraints

- React 19 + TypeScript + Vite; runtime dependencies are `react`, `react-dom`, and `@noble/post-quantum@0.8.0` only.
- Self-hosted Inter and IBM Plex Mono `.woff2` files under `public/fonts/`; zero external network requests.
- No accounts, cookies, localStorage/sessionStorage, analytics, billing, or custom backend code.
- Zero `innerHTML`/`dangerouslySetInnerHTML`; zero `JSON.parse` in `src/` (strict BigInt-only parser throughout).
- Invite secrets travel only in the `#fragment`, are captured at bootstrap in `src/main.tsx`, and are scrubbed with
  `history.replaceState` before React renders (safe under `<StrictMode>`).
- Formatted `src/` code (TS/TSX/CSS, <= 180 chars/line except pinned pubkey) is verified by `scripts/check.sh`.

## Commands

```bash
npm install
npm run dev          # http://localhost:5173 (proxies /api/v1/* to REDEAL_UPSTREAM, default http://127.0.0.1:8080)
npm run build        # tsc --noEmit && vite build
npm run check        # format hygiene, typecheck, pubkey fingerprint, invariant guards, LOC budget, unit tests
npm run test:e2e     # Playwright E2E (needs REDEAL_SERVER_BIN, see below)
```

## Environment variables

| Variable | Used by | Purpose |
| --- | --- | --- |
| `REDEAL_UPSTREAM` | `vite.config.ts` dev/preview proxy | Local Redeal base URL (default `http://127.0.0.1:8080`). |
| `VITE_REDEAL_PUBKEY` | Build time (`src/crypto/pubkey.ts`) | Optional `mldsa65:<3904 hex>` override for a local dev signer or self-hosted Redeal. Must match strictly; invalid values fail fast. |
| `REDEAL_SERVER_BIN` | Playwright (`playwright.config.ts`) | Path/name of the compiled Redeal `v2.3.0` `server` binary. |
| `E2E_DB_PATH` | Playwright + VOID test fixture | SQLite path for the local `--dev-insecure-signer` server (default `/tmp/blind-overlap-e2e.db`). |
| `E2E_REDEAL_PORT`, `E2E_APP_PORT` | Playwright + `scripts/e2e-app.sh` | Override test ports 18080 / 4173. |
| `SITE_ADDRESS`, `SITE_ROOT` | `Caddyfile` | Production domain (default `blindoverlap.example`) and built `dist/` directory (default `/srv/blind-overlap/dist`). |

## Local end-to-end flow

1. Start a local Redeal dev server (compiled from the public `redeal-dev/redeal` `v2.3.0` server):
   `server --dev-insecure-signer --db /tmp/redeal.db --bind 127.0.0.1:8080`
2. Build with its advertise key so offline receipts verify:
   `VITE_REDEAL_PUBKEY="$(curl -s http://127.0.0.1:8080/v1/status | sed -n 's/.*"current_pubkey":"\([^"]*\)".*/\1/p')" npm run build`
3. Run `npm run dev` (or `npm run preview` after building). Open two tabs and use **Load sample** on `/` and on the
   invite link.

### Playwright E2E

`tests/e2e/` boots a fresh local Redeal `server --dev-insecure-signer` on `127.0.0.1:18080`, reads
`current_pubkey` from `/v1/status`, builds the app with `VITE_REDEAL_PUBKEY` via `scripts/e2e-app.sh`, and serves the
production bundle through `vite preview` on `127.0.0.1:4173`. Point `REDEAL_SERVER_BIN` at the compiled binary:

```bash
REDEAL_SERVER_BIN=/path/to/redeal/server npm run test:e2e
```

Coverage: `exists` / `count` / `tags` flows, 1,000-item reveal (`> 64 KiB`, within the 128 KiB `/reveal` cap), tamper
rejection (`n`, `p`, `max_items`), seat-claim 409 recovery, both VOID flaker paths (using a test-only SQLite deadline
backdate for the otherwise 10-minute reveal window), `/verify` upload/paste for COMPUTED and VOID certs, CSV/input
rules, proxy allowlist + body caps, 360px overflow, `@media print`, and the automated zero-leak / zero-storage /
zero-external-origin gate.

## Production deployment (`Caddyfile`)

`Caddyfile` serves the static SPA and proxies only the 7 allowlisted `/api/v1/*` routes to Redeal. It sets TLS 1.3
(`x25519mlkem768 x25519 secp384r1`), deferred security header overrides (CSP without `unsafe-inline`, HSTS,
`no-store`, `noindex, nofollow` on `/join/*` and `/api/*`), mutually exclusive body caps (`4KiB` commit/cancel,
`128KiB` reveal, `64KiB` other API), strict disk-only `/assets/*` and `/fonts/*`, SPA fallback only for `/`,
`/join/*`, `/why`, `/verify`, and redacted/skipped access logs.

Two upstream topologies are provided as snippets. In the `(redeal_upstream)` snippet, swap the single active
`import redeal_loopback` line with `import redeal_remote` (and comment out the old one) to move from the recommended
same-VPS loopback topology to a remote `https://redeal.dev` upstream. Both use `response_header_timeout 35s` and
`read_timeout 40s` for 25s long-polls.

## Trust boundary (honest summary)

- Plaintext lists and `p0` never leave the browser; the invite token is held in the `#fragment` and sent only as a
  `Bearer` header to the same-origin `/api/v1/*` proxy.
- Redeal sees only blinded 64-hex tags in volatile zeroized RAM during computation, and persists deal metadata plus
  the signed certificate (`matched_tags` only in Matches mode).
- The Caddy proxy terminates TLS and forwards `/api/v1/*`; access logs drop `Authorization`/`Referer`/`Cookie`, redact
  `after_state`/`wait_s`, delete `token`/`secret`, and skip certificate paths entirely.
- In any two-party set intersection an adversarial Party A can test guesses across fresh checks. Party B's Terms Card
  warns to accept checks only from known counterparties, and nothing is ever checked silently or automatically.
