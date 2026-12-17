# Blind Overlap v0.1 — Technical & UX Specification

*Version: `0.1` · Built on the public Redeal clearing protocol (`https://redeal.dev`, `overlap.v1`, server `v2.3.0`)*

`<BRAND>` (`https://<domain>`) is a **100% free, zero-signup, zero-database, zero-backend-code** static web app for running 2-party private overlap checks in ~60 seconds. Plaintext lists and the per-deal blinding secret (`p0`) never leave the browser; [Redeal](https://redeal.dev) (`overlap.v1`) acts as the open-source clearinghouse and `ML-DSA-65` certificate signer.

---

## 1. Product Summary, Launch Wedge & Explicit v0.1 Cuts

### 1.1 Launch Wedge & Core Promise
**v0.1 wedge:** **B2B Partnerships & Co-Selling** (*"See how many customer accounts you share with a partner — without uploading either list"*).

- **How it works for humans:**
  1. **Party A** opens `/`, pastes or drops a CSV of customer domains (up to 1,000 items), seals it locally in the browser, and sends a single invite link over Slack/Zoom/email.
  2. **Party B** opens `/join/<deal_id>#...` (no signup, no paywall), reviews the exact terms card, pastes or drops their list, and clicks **Seal & Compare**.
  3. Both browsers reveal blinded HMAC tags to Redeal in RAM, decode the result locally, and verify the signed `ML-DSA-65` certificate offline.
- **Single adoption metric (zero PII):** `overlap.v1` deals reaching `CERTIFIED` (meaning **both** Party A and Party B completed a check).

### 1.2 Explicit v0.1 Cuts (Deferred Until User Pull)

| Cut from Full Spec | Why Cut for v0.1 | Re-Entry Trigger |
|---|---|---|
| **Stripe Checkout, Pro Pass, Ed25519 minting, Edge KV, Postmark/Resend, `402` proxy** | Eliminates 100% of custom backend code, secrets, and billing ops before demand is proven. All 3 caps (`100` / `250` / `1,000`) are free. | Users run checks weekly and request `> 1,000` items or team/org billing. |
| **Async 1h/24h windows & `.check-key.enc` encrypted resume files** | Heavy UX/crypto surface for an unproven workflow; one fixed live window (`30m` commit / `10m` reveal) fits Slack/Zoom handoffs cleanly. | Measurable `EXPIRED` deals caused by Party B opening links hours later. |
| **Split-Channel 6-word Diceware passkey (`7,776` wordlist + 600k PBKDF2)** | Adds friction to the 60s loop. *Tradeoff:* invite link is a one-time bearer link; UI states plainly to send it directly over a private channel. | M&A/legal/security users explicitly ask for second-channel passkey gating. |
| **Extra presets (`iocs`, `iocs-raw`, `exact-cs`)** | Outside the B2B partnership launch wedge. | Threat-intel or SKU/ID users ask for them. |
| **Custom PDF report engine, saved templates, sandbox widget, 4 legal pages, reproducible-hash CI pipeline** | Premature polish. Replaced by clean `@media print` audit sheet, inline live blinding preview on `/`, 1-click sample demo, and concise inline privacy/trust-boundary disclosure on `/verify`. | Enterprise security reviews or deal-room buyers request them. |

---

## 2. Architecture, Static Deployment & Caddy Reverse Proxy

### 2.1 Stack & Dependencies
- **Frontend:** Static SPA built with **TypeScript + React 19 + Vite** (bundled strictly offline).
- **Runtime npm dependencies (pinned, minimal):** `react`, `react-dom`, `@noble/post-quantum@0.8.0`.
- **Zero external requests:** No Google Fonts, no external CDNs, no analytics scripts, no cookies, no `localStorage`/`sessionStorage` persistence of list data or deal secrets. Self-host `Inter` and `IBM Plex Mono` `.woff2` files under `public/fonts/`.

### 2.2 Why a Same-Origin Proxy Is Required
`https://redeal.dev/v1/*` does not emit CORS (`Access-Control-Allow-Origin`) headers. Browser calls hit `/api/v1/*` on `https://<domain>`, and Caddy forwards strictly allowlisted routes to Redeal.

### 2.3 Caddy Configuration & Hardening
Deploy static files + a single Caddy vhost matching Redeal's security posture:

- **TLS:** `protocols tls1.3`, `curves x25519mlkem768 x25519 secp384r1`
- **Security Headers (all responses, using Caddy deferred `>` overrides so Topology 2 `reverse_proxy https://redeal.dev` overwrites rather than duplicates upstream headers):**
  - `>Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `>X-Content-Type-Options: nosniff`
  - `>Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
  - `>Referrer-Policy: no-referrer`
  - `>Cache-Control: no-store`
  - `-Server`
- **Crawler Header (`X-Robots-Tag: noindex, nofollow`):** Applied on `/join/*` and `/api/*`.
- **Strict 7-Route `/api/v1/*` Allowlist (exact `(method, path)` pairs; every other `/api/*` path or method returns `404`):**
  1. `GET /api/v1/status` → `GET /v1/status`
  2. `POST /api/v1/deals` → `POST /v1/deals`
  3. `GET /api/v1/deals/{d_[0-9a-f]{64}}` → `GET /v1/deals/{id}` (preserves `?after_state=...&wait_s=...`)
  4. `POST /api/v1/deals/{d_[0-9a-f]{64}}/commit` → `POST /v1/deals/{id}/commit`
  5. `POST /api/v1/deals/{d_[0-9a-f]{64}}/reveal` → `POST /v1/deals/{id}/reveal`
  6. `POST /api/v1/deals/{d_[0-9a-f]{64}}/cancel` → `POST /v1/deals/{id}/cancel`
  7. `GET /api/v1/certificates/{c_[0-9a-f]{64}}` → `GET /v1/certificates/{id}`
- **Matching Body Caps (enforced via mutually exclusive Caddy `request_body` matchers):**
  - `/api/v1/deals/*/commit` and `/api/v1/deals/*/cancel`: `max_size 4KiB`
  - `/api/v1/deals/*/reveal`: `max_size 128KiB`
  - All other `/api/v1/*` (including `POST /api/v1/deals`): `max_size 64KiB`
- **Two Supported Upstream Topologies (same `Caddyfile` pattern, 2-line swap):**
  1. **Same-VPS Loopback (Recommended):** `reverse_proxy 127.0.0.1:8080` with `header_up X-Real-IP {remote_host}`, `header_up -X-Forwarded-For`, `header_up -X-Forwarded-Host`, `header_up -X-Forwarded-Proto`. Preserves per-visitor IP rate limits at Redeal.
  2. **Remote Upstream (`https://redeal.dev`):** `reverse_proxy https://redeal.dev` with `header_up Host redeal.dev`, `header_up -X-Real-IP`, `header_up -X-Forwarded-For`, `header_up -X-Forwarded-Host`, and `header_up -X-Forwarded-Proto` (prevents visitor IP leakage into remote access logs and prevents client-spoofed `X-Real-IP`). Note that all users share the proxy's egress IP against Redeal's limits (`~12–32` new deals/min on Table A; `120` req/min / `~25` concurrent live deals on Table B).
- **Long-Poll Timeout Budget:** Upstream `?wait_s=25` holds responses open up to `25s`; configure Caddy `transport http { response_header_timeout 35s }` (and `read_timeout 40s`) so long-polls never drop prematurely.
- **Zero Sensitive Logging:** Delete `request>headers>Authorization`, `request>headers>Referer`, `request>headers>Cookie`; replace `after_state`/`wait_s` and delete `token`/`secret` query params in access logs; skip access logging entirely (`log_skip @redact`) using `@redact path /api/v1/certificates/* /v1/certificates/*` so stripping `/api` via `handle_path` does not bypass redaction.
- **SPA Routing vs. Missing Assets:** Match `/api/*` first (returning `404` for non-allowlisted API paths), serve `/assets/*` and `/fonts/*` strictly from disk (`404` if missing), and fall back to `/index.html` only for app routes (`/`, `/join/*`, `/why`, `/verify`).
- **Local Dev Parity:** `vite.config.ts` dev proxy enforces the identical 7-route `/api/v1/*` allowlist and `4KiB`/`128KiB`/`64KiB` body limits when proxying to local `server --dev-insecure-signer`.

---

## 3. Client-Side Operator-Blind Cryptographic Protocol

All sensitive operations run in browser JS using native `crypto.subtle` and `crypto.getRandomValues`.

### 3.1 Per-Deal Secret, `#fragment` Handoff & `terms_hash`
1. Generate 32 random bytes `p0Bytes = crypto.getRandomValues(new Uint8Array(32))` and Base64url-encode without `=` padding into a 43-character string `p0B64Url`.
2. Compute `terms_hash` before calling `POST /api/v1/deals` so neither party nor an intermediary can swap `mode`, `max_items`, `preset_id`, or `p0` (representing `max_items` as `BigInt` consistently in `jcsStringify` across Party A and Party B):
   ```ts
   const p0Bind = "sha256:" + lowercaseHex(await sha256(utf8("blind-overlap-p0-bind-v1:" + p0B64Url)));
   const termsObj = { max_items: BigInt(maxItems), mode, p0_bind: p0Bind, preset_id: presetId };
   const terms_hash = "sha256:" + lowercaseHex(await sha256(utf8(jcsStringify(termsObj))));
   ```
   *(Because v0.1 uses one fixed live TTL pair `commit_ttl_s = 1800`, `reveal_ttl_s = 600`, Party B verifies `reveal_deadline - commit_deadline === 600n` directly from `GET /api/v1/deals/{id}`.)*
3. Format Party B's invite link:
   ```text
   https://<domain>/join/<deal_id>#t=<party_b_invite_token>&p=<p0B64Url>&n=<preset_id>
   ```
   - **Single-link bearer posture (explicit UI tradeoff):** Anyone holding the link before Party B joins can claim Party B's single seat. The UI displays a clear warning (*"Send directly over a private message — anyone with this link can take your partner's seat once"*), especially prominent when `mode === "tags"`.
4. **Immediate Fragment Scrubbing (Party B, Bootstrap):** On `/join/<deal_id>`, capture and parse `location.hash` into RAM **once at app bootstrap (`src/main.tsx`, before `createRoot(...).render(...)`)**, pass the parsed fragment into `JoinDealPage`, and immediately execute:
   ```ts
   history.replaceState({}, "", location.pathname);
   ```
   *(Never parse/scrub inside a React `useEffect` or `useState` initializer, because React 19 `<StrictMode>` double-invocation would scrub on pass 1 and fail on pass 2.)*
   Reject malformed fragments (`t` must match `^it_[0-9a-f]{64}$`, `p` must decode to exactly 32 bytes via strict unpadded Base64url, `n` must be in `["domains", "emails", "exact"]`).
5. **HKDF Key Derivation:** Once `deal_id` and `preset_id` are verified, derive a non-extractable `HMAC-SHA256` `CryptoKey` directly via `HKDF-SHA256`, always zeroing `p0Bytes` in a `finally` block (including on early abort/pre-commit rejection):
   ```ts
   let pepperKey: CryptoKey;
   try {
     const hkdfKey = await crypto.subtle.importKey("raw", p0Bytes, "HKDF", false, ["deriveKey"]);
     pepperKey = await crypto.subtle.deriveKey(
       {
         name: "HKDF",
         hash: "SHA-256",
         salt: utf8("blind-overlap-kdf-v1:" + dealId),
         info: utf8("pepper-v1:" + presetId),
       },
       hkdfKey,
       { name: "HMAC", hash: "SHA-256", length: 256 },
       false,
       ["sign"]
     );
   } finally {
     p0Bytes.fill(0);
   }
   ```

### 3.2 Deterministic Normalization Presets (`n`)
Normalization is strictly a pure function `normalize(presetId, rawInput): string | null` (returning `null` for blank or malformed rows, which are counted and skipped). Reject ASCII control (`\x00-\x1f\x7f`), C1 (`\x80-\x9f`), and Bidi/zero-width/BOM characters (`\u061C`, `\u200B-\u200F`, `\u202A-\u202E`, `\u2066-\u2069`, `\uFEFF`) across all presets. Factor out a shared `normalizeHostname(host, { stripWww }): string | null` helper that first rejects empty `host` or any `host` matching `/[:/?#@\\\s]/`, then parses `const u = new URL("https://" + host)` in `try/catch` (returning `null` on `TypeError` or unless `u.pathname === "/" && u.port === "" && u.username === "" && u.password === "" && u.search === "" && u.hash === ""`), runs `u.hostname` WHATWG/UTS #46 normalization **before** stripping optional single trailing `.` (rejecting `..`) and optionally stripping leading `www.`, rejects IPv4/IPv6 literals, `_`, and single-label hosts, and requires `>= 2` dot-separated ASCII labels (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`, final TLD `>= 2` chars and not all-numeric, total length `<= 253`):

| Preset ID (`n`) | Rule Summary | Examples |
|---|---|---|
| `domains` *(default)* | `trim` → `lowercase` → strip leading scheme (`^[a-z][a-z0-9+.-]*://`) → strip path/query/hash (`[/?#].*$`) **before** stripping userinfo (`^[^/@]+@`) → strip trailing `:port` (rejecting `[...]` brackets) → `normalizeHostname(host, { stripWww: true })`. | `HTTPS://WWW.Acme.com/pricing?x=1` → `acme.com` |
| `emails` | `NFKC` → `trim` → `lowercase` → reject control/C1/Bidi/ZW/BOM chars → split on single `@` into `local` and `domain` → require `local` `1..=64` UTF-8 bytes with no whitespace → `normalizeHostname(domain, { stripWww: false })` (rejects scheme/userinfo/path/port). **Explicit UI note:** *Does not strip Gmail dots or `+alias`.* | ` Alice@Acme.COM ` → `alice@acme.com` |
| `exact` | `NFKC` → reject control/C1/Bidi/ZW/BOM chars → collapse internal `\s+` to single ASCII space `" "` → `trim` → `lowercase` → reject empty. **Explicit UI note:** *Use Domains for company lists (`Acme Inc.` and `Acme Corp` will not match).* | `"  Acme   Corp "` → `"acme corp"` |

- **Deduplication rule:** Track `seenNorms: Set<string>`. If two raw lines normalize to the same `normItem`, keep the **first-seen** original display string in `localLookup` and increment the duplicate counter shown in the UI audit summary.

### 3.3 Domain-Separated `HMAC-SHA256` Blinding & CSPRNG Dummy Padding
1. For each unique `normItem`:
   ```ts
   const msgBytes = utf8("v1:" + presetId + ":" + normItem);
   const sigBuf = await crypto.subtle.sign("HMAC", pepperKey, msgBytes);
   const tagHex = lowercaseHex(new Uint8Array(sigBuf)); // 64 lowercase hex chars
   localLookup.set(tagHex, firstSeenRawDisplay);
   ```
   *(Require `1 <= localLookup.size <= max_items` before sealing.)*
2. **Always-on CSPRNG Dummy Padding:** User chooses cap `max_items` in `{100, 250, 1000}` (`250` default). Pad `paddedTags` up to `max_items`:
   ```ts
   while (paddedTags.size < maxItems) {
     const rnd = crypto.getRandomValues(new Uint8Array(32));
     paddedTags.add(lowercaseHex(rnd));
   }
   ```
   > **Security invariant:** Dummy tags **must** come from `crypto.getRandomValues`, never deterministically from `pepperKey`. Both parties hold `pepperKey`; deterministic dummies would let a counterparty predict or collide with them.

### 3.4 Canonical Ordering & Redeal Commitment
1. Sort in strict ASCII/UTF-8 byte order (**never** bare `.sort()` or `localeCompare`):
   ```ts
   const sortedTags = Array.from(paddedTags).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
   ```
2. Generate 32-byte salt:
   ```ts
   const saltBytes = crypto.getRandomValues(new Uint8Array(32));
   const saltHex = lowercaseHex(saltBytes);
   ```
3. Canonicalize `inputObj = { tags: sortedTags }` with RFC 8785 JCS and hash `inputJcsBytes || saltBytes` (**raw 32 bytes of `saltBytes`, never the 64 ASCII chars of `saltHex`**):
   ```ts
   const inputJcsBytes = utf8(jcsStringify({ tags: sortedTags }));
   const preimage = new Uint8Array(inputJcsBytes.length + saltBytes.length);
   preimage.set(inputJcsBytes, 0);
   preimage.set(saltBytes, inputJcsBytes.length);
   const commitment = "sha256:" + lowercaseHex(new Uint8Array(await crypto.subtle.digest("SHA-256", preimage)));
   preimage.fill(0);
   ```

### 3.5 Offline `ML-DSA-65` & Strict Schema Verification
Bundle `@noble/post-quantum@0.8.0` (`ml_dsa65` from `@noble/post-quantum/ml-dsa.js`) alongside the default hardcoded `redeal.dev` pubkey (`mldsa65:<3904 lowercase hex>` from `redeal-dev/redeal` `docs/redeal.dev.pubkey`, verified at build time against raw-1,952-byte SHA-256 `sha256:558a69843481afe8db71f05fefeccd6c846a9a0bd079de5c987f74bffd6a7159`). `src/crypto/pubkey.ts` also allows an optional build/dev-time override `import.meta.env.VITE_REDEAL_PUBKEY` (validated strictly against `^mldsa65:[0-9a-f]{3904}$`) so local `--dev-insecure-signer`, Playwright E2E, and Topology 1 self-hosted deployments verify cleanly without runtime key fetching.

1. **Strict Integer-Preserving Parser (`parseStrictJson` — never `JSON.parse` on certs/API verification):**
   - Depth limit `MAX_DEPTH = 64`.
   - Reject floats, exponents (`e`/`E`), `+`, `-0.0`, leading zeros (`01`, `-01`); parse integers as `BigInt` strictly in `[-9223372036854775808n, 18446744073709551615n]` (`-0` maps to `0n`).
   - Reject duplicate object keys (including escaped forms like `{"a":1,"\u0061":2}`), lone UTF-16 surrogates, and non-RFC-8259 whitespace (`\u00A0`, `\uFEFF`, etc.).
   - `jcsStringify(val)` sorts object keys by UTF-16 code units, serializes `BigInt` integers cleanly without quotes, uses minimal RFC 8785 escaping, and omits zero whitespace.
2. **Signature Verification:**
   - Verify `cert.signature` matches `^mldsa65:[0-9a-f]{6618}$` (3,309 bytes).
   - Build `payload` without `"signature"`, encode `msg = utf8(jcsStringify(payload))`.
   - Call `ml_dsa65.verify(sigRawBytes, msg, pubkeyRawBytes)` — **omit the options/context argument** so pure FIPS 204 ML-DSA uses the empty context `""` matching Redeal.
3. **Closed-Key Structural Validation (`COMPUTED` & `VOID`, parity with `redeal` `verify.py`):**
   - **Common:** `cert_version === "2"`, `mechanism === "overlap.v1"`, `outcome` in `["COMPUTED", "VOID"]`. Required top-level keys: `cert_version`, `cert_id` (`^c_[0-9a-f]{64}$`), `deal_id` (`^d_[0-9a-f]{64}$`), `outcome`, `mechanism`, `parties`, `result`, `properties`, `timing`, `signature` (plus `void_flakers` iff `outcome === "VOID"`; optional `terms_hash` `^sha256:[0-9a-f]{64}$` and `external_ref` `1..=128` UTF-8 bytes passing the `_is_printable` rule: non-whitespace-only, zero ASCII control `\x00-\x1f\x7f`, C1 `\x80-\x9f`, or Bidi/zero-width/BOM characters — reject any other key).
   - **`parties`:** Exactly 2 entries (`index` `0n` then `1n`), unique `label` (`1..=64` UTF-8 bytes, `label.trim() === label`, passing `_is_printable`), closed keys `{index, label, commitment}` (no `role`, no `did_not_bid`), `commitment` matching `^sha256:[0-9a-f]{64}$`.
   - **`COMPUTED`:** `properties === ["sealed_sets"]`; `timing` closed to `{created_at, commits_closed_at, reveals_closed_at, computed_at}` (`BigInt`s, `created_at <= commits_closed_at <= reveals_closed_at <= computed_at`). `result` has `method === "sealed_overlap"`, `mode` in `["exists", "count", "tags"]`, `1n <= max_items <= 1000n`, boolean `overlap`, exact closed keys per mode:
     - `exists`: `{max_items, method, mode, overlap}`
     - `count`: `{max_items, method, mode, overlap, overlap_count}` (`0n <= overlap_count <= max_items`, `overlap === (overlap_count > 0n)`)
     - `tags`: `{matched_tags, max_items, method, mode, overlap, overlap_count}` (`0n <= overlap_count <= max_items`, `overlap === (overlap_count > 0n)`, `Array.isArray(matched_tags)`, `matched_tags.length === Number(overlap_count)`, each `^[0-9a-f]{64}$`, strictly ascending `matched_tags[i] < matched_tags[i+1]`).
   - **`VOID`:** `result === null`, `properties === []`, `timing` closed to `{created_at, commits_closed_at, computed_at}` (`BigInt`s, `created_at <= commits_closed_at <= computed_at`, no `reveals_closed_at`), `void_flakers` non-empty (`1..=2` entries) ordered by ascending `index` in `0n..=1n`, closed item keys `{index, label, commitment}` matching `parties[index]`.
4. **Live-Session Binding Checks:** Before displaying a verified result inside `/` or `/join/:dealId`, confirm `cert.deal_id === session.dealId`, `cert.parties[session.partyIndex].commitment === session.commitment`, `cert.terms_hash === session.termsHash`, and (for `COMPUTED`) `cert.result.mode === session.mode` and `cert.result.max_items === BigInt(session.maxItems)`. When `cert.outcome === "COMPUTED"` and `session.mode === "tags"`, also fail closed if `cert.result.overlap_count > BigInt(localLookup.size)` or any entry in `cert.result.matched_tags` is missing from `localLookup`.

### 3.6 Counterparty Oracle Threat Posture (Honest Disclosure)
- In any 2-party set-intersection protocol, an adversarial Party A can send guesses (`acme.com` + random dummies) to probe whether Party B holds them.
- **v0.1 Posture:** (1) Party B's Terms Card explicitly warns: *"Only accept checks from counterparties you know and trust — repeated checks from an untrusted sender can probe whether items appear in your list."* (2) Every probe requires a fresh deal and manual upload by Party B. (3) Never add silent/automated Party B re-checks without explicit per-check human consent.

---

## 4. Redeal `v2.3.0` API Integration & Resilience

- **Fixed Session Window:** `commit_ttl_s = 1800` (30m), `reveal_ttl_s = 600` (10m).
- **`POST /api/v1/deals` Payload:**
  ```json
  {
    "mechanism": "overlap.v1",
    "parties": [{ "label": "Party A" }, { "label": "Party B" }],
    "params": { "mode": "count", "max_items": 250 },
    "commit_ttl_s": 1800,
    "reveal_ttl_s": 600,
    "terms_hash": "sha256:..."
  }
  ```
  *(Never include `role`, and never put company/client names into `parties[].label` or `params.item`.)*
- **Party A Create-then-Seal Atomicity:** Party A creates the deal (`201` -> `OPEN`), immediately computes commitment, and calls `POST /api/v1/deals/{id}/commit` (`Authorization: Bearer <parties[0].invite_token>`). **Only after `/commit` returns `200`** does the UI show the copyable invite link. If `/commit` fails irrecoverably before completing, automatically call `POST /api/v1/deals/{id}/cancel` (`Authorization: Bearer <creator_token>`) and show an error so no broken invite link is ever handed out.
- **Party B Mandatory Pre-Commit Checks (`GET /api/v1/deals/{id}` parsed via `parseStrictJson` with `Authorization: Bearer <invite_token>`):**
  Reject immediately with a distinct, actionable error screen unless ALL hold (every integer field checked as `typeof x === "bigint"`):
  - `deal.mechanism === "overlap.v1"`
  - `deal.parties.length === 2`, `deal.parties[0].label === "Party A"`, and `deal.parties[1].label === "Party B"`
  - `deal.state` is `"OPEN"` or `"COMMITTING"`
  - `deal.your_party_index === 1n`, `deal.parties[1].committed === false`, `deal.parties[1].did_not_bid === false`
  - `deal.params` has exact key set `{"mode", "max_items"}` (rejecting extra keys like `item`), `deal.params.mode` in `["exists", "count", "tags"]`, and `deal.params.max_items` strictly in `{100n, 250n, 1000n}`
  - `(deal.reveal_deadline - deal.commit_deadline) === 600n`
  - `deal.terms_hash === recomputedTermsHash` (from `deal.params.mode`, `deal.params.max_items`, fragment `n`, and fragment `p`)
  - `(deal.commit_deadline - deal.server_now) >= 30n` (show amber caution banner during pre-commit if `< 180n`; during `REVEALING`, show amber caution if `(deal.reveal_deadline - serverNow) < 180n`).
- **Long-Polling & Resilience Loop (`wait_s = 25`):**
  - Always pass both `?after_state=<currentState>&wait_s=25` together (`400 INVALID_PARAMS` if one is omitted).
  - Track `clockSkew = Number(server_now) - Math.floor(Date.now() / 1000)` for accurate countdowns.
  - Honor `Retry-After` header (with jittered exponential backoff fallback) on `429 RATE_LIMITED` and `503 SIGNER_UNAVAILABLE`, and backoff-retry `GET /api/v1/deals/{id}` on transient `502`/`504`/network drops so upstream server restarts recover cleanly.
  - **Auto-re-reveal on server restart:** If `deal.state === "REVEALING"` and `deal.parties[you].revealed === false`, automatically submit (or re-submit) `POST /api/v1/deals/{id}/reveal` with `{ input: { tags: sortedTags }, salt: saltHex }`.
  - **Direct Cert Shortcut:** When the 2nd revealer's `POST /reveal` returns `200` with `cert_id`, immediately fetch `GET /api/v1/certificates/{cert_id}`.
  - **409 Recovery:** If `/commit` or `/reveal` returns `409` (`DEAL_EXPIRED`, `DEAL_VOID`, `INVALID_STATE`, `ALREADY_COMMITTED`), re-fetch `GET /api/v1/deals/{id}`. If the `409` came from `/commit` with `deal.your_party_index === 1n` and the re-fetched deal reports `state === "REVEALING"` or `parties[1].committed === true`, transition cleanly to the `§6.1` *"Seat already taken"* error view; otherwise transition cleanly to the terminal UI (`CERTIFIED` / `VOID` / `EXPIRED` / `CANCELLED`).
  - **Navigation & Tab-Close Guards:** Attach `beforeunload` warning **and** guard in-app SPA navigation (`Layout.tsx`: `New check` confirms before discarding; `Why` and footer `Verify a receipt` switch to `target="_blank" rel="noopener"` whenever `leaveActive` is true, navigating same-tab otherwise) whenever a deal is active (`COMMITTING`/`REVEALING`) **or** a pre-commit `/join/:dealId` invite session is loaded in RAM (preserving scrubbed `#fragment` secrets). Warn in the Waiting Room not to refresh or close the tab.

---

## 5. Visual Design System & Trust Craft

Trust is the product. The UI must feel like a calm, flat monochrome editorial security/finance tool — white canvas, crisp borders, high typographic hierarchy, and **zero** dark-mode hacker/Web3 clichés.

### 5.1 Design Tokens (`src/styles/tokens.css`)
- **Surfaces & Borders:**
  - `--bg-page: #ffffff`, `--bg-card: #ffffff` (flat bordered surfaces, `1px solid #e5e7eb`, `border-radius: 8px`, `--shadow-card: none`)
  - `--bg-subtle: #f9fafb` (left-bordered callouts, code/hash wells, preview panels)
- **Typography (Self-Hosted `/fonts/`):**
  - `--font-sans: "Inter", -apple-system, BlinkMacSystemFont, sans-serif`
  - `--font-mono: "IBM Plex Mono", ui-monospace, monospace` (used for hashes, tags, countdowns with `font-variant-numeric: tabular-nums`)
- **Text Hierarchy (all WCAG AA+ on both `--bg-card` and `--bg-subtle`):**
  - `--text-primary: #111827` (`17.74:1` on white)
  - `--text-secondary: #4b5563` (`7.56:1` on white, `7.23:1` on `#f9fafb`)
  - `--text-muted: #59606b` (`6.34:1` on white, `6.07:1` on `--bg-subtle` `#f9fafb`, `5.12:1` on `#e5e7eb`)
- **Semantic Accents:**
  - `--accent-primary: #111827` / hover `#000000` (primary buttons, white text `17.74:1`)
  - `--status-verified-border: #166534`, `--status-verified-text: #166534` (offline `ML-DSA-65` verified badge & local privacy indicators)
  - `--status-warn-border: #b45309`, `--status-warn-text: #92400e` (left-bordered callout for bearer link / low-TTL warnings)
  - `--status-error-border: #991b1b`, `--status-error-text: #991b1b` (`VOID`, tamper rejection, malformed input)
- **Layout & Accessibility:**
  - Centered single-column workspace (`max-width: 720px`, `padding: 36px 16px 52px`), clean down to `360px` viewports.
  - Visible `2px solid #111827` `outline-offset: 2px` focus rings on all interactive elements; `<pre tabindex="0">` on wide hash/JSON blocks; zero `innerHTML` anywhere (React JSX text nodes only).

### 5.2 Signature Trust-Building UX Details
1. **Minimal Topbar & Footer (`Layout.tsx`):** Monochrome mark + `Blind Overlap` on the left, subtle `Why` (`/why`) and `New check` actions on the right, and a quiet single-line footer (`Open-source browser overlap check. Support & feature requests: hello@redeal.dev` + `GitHub` `https://github.com/redeal-dev/blind-overlap` + `Verify a receipt` `/verify`).
2. **Inline Live Blinding Preview (inside list input step, before any network call):** Shows the user's **actual first valid row** transforming live (`Scrambled locally: northwind.io → c51959…f039`, plus `"Sent to server, padded with decoys to N items so your list size stays hidden."`). Note: Party A generates a temporary preview key until sealing (or uses their newly created `pepperKey` for the actual seal).
3. **1-Click Sample Lists (preset-matched for instant 2-tab self-testing):** Both `/` and `/join/:dealId` offer **"Load sample"** populating 5 preset-matched sample entries (domains, emails, or exact company strings matching the active `preset_id`, overlapping on 2 entries) so evaluators can run a complete two-tab check in 15 seconds without hunting for CSVs.
4. **Clean `@media print` Audit Sheet:** Hides buttons/nav/chrome and prints a clean formal compliance sheet containing: check date/UTC timestamps, `deal_id`, `cert_id`, mode, cap, party commitments, verified outcome, and a clear scope box stating cryptographic proof resides in the downloaded receipt file (`blind-overlap-cert-<id>.json`).

---

## 6. Screens, CSV Rules & Repository Structure

### 6.1 Four Routes
1. **`/` — Party A (Create, Seal, Wait, Result):**
   - **Configure & Input:** Single calm card (no multi-page wizard bloat):
     - Disclosure Mode (`Show`): `Count` (default), `Yes / No`, `Matches` (with inline note when `Matches` is picked reminding Party A to share the invite link privately).
     - Format Preset (`Format`): `Domains` (default), `Emails`, `Exact Text`.
     - List Size Cap (`List limit`): `100`, `250` (default), `1,000` (padded with random decoy codes so partner cannot see exact list size).
     - Paste textarea OR CSV drag-and-drop/file picker (preserving raw uploaded CSV rows and raw textarea text across preset switches; uploaded `.csv` files always parse via `csv.ts`, whereas pasted textarea text splits tabs (`\t`) as multi-column TSV and triggers comma multi-column splitting **only** when `nonEmptyRows.length >= 2` **and** either row 0 has `>= 2` columns matching a known header OR (`presetId !== "exact"` and every non-empty row has identical column count `>= 2`) — otherwise treating each pasted line as a single raw item so `"Acme, Inc."` is never split) + **"Load sample"**.
     - Live Normalization Audit (`98 valid, 2 skipped, 4 duplicates`) + Inline Live Blinding Preview.
     - Primary button: **"Create invite link"** (disabled with clear inline guidance when `valid === 0` or `valid > max_items`; never silently truncates).
   - **Waiting Room:** Shown only after `POST /commit` succeeds. Displays 1-click **Copy invite link** (never prints `#fragment` tokens in visible page logs/analytics, shows masked preview + copy button), private-channel reminder, live `30:00` countdown, explicit warning not to refresh or close the tab while waiting, and `Waiting for partner…` → `Comparing lists…` progress indicator.
   - **Result View (shared component):** Verdict banner, `Verified offline` badge, decoded matches table + search + safe CSV export (`tags` mode only, when `rows.length > 0`), **Download receipt** (`blind-overlap-cert-<id>.json`), copyable `uvx redeal verify cert.json` command (appending `--pubkey '<activePubkey>'` when `VITE_REDEAL_PUBKEY` overrides the default key), **Print summary** button, and **"Clear & start over"** button (zeroes `saltBytes`, clears `localLookup` / `pepperKey` / React state, and navigates cleanly to `/` via `window.location.replace("/")` so Party B is never stranded on a scrubbed `/join/:id` URL).
   - **Terminal Error Views:**
     - `VOID`: Reads `cert.void_flakers` and attributes blame strictly by `flaker.index` (`0n` → `"Party A"`, `1n` → `"Party B"`, both → `"Both parties"`), e.g., *"Check voided: Party B did not finish in time"*, annotating live party roles (`(you)` / `(your partner)` / `(sender)`), with downloadable `VOID` receipt.
     - `EXPIRED` / `CANCELLED`: Neutral copy (*"The check timed out before both sides finished. Nothing was shared."* / *"The sender cancelled the check before both sides locked in."*).

2. **`/join/:dealId` — Party B (Inspect Terms, Seal, Result):**
   - Bootstrap (`src/main.tsx`) captures `#fragment` into RAM and scrubs the URL before React renders.
   - **Explicit Error Views (before showing Terms Card):**
     - *Missing/malformed `#fragment`* (e.g., refreshed page or link-preview-stripped chat): explain that invite secrets stay in the link fragment and were missing — ask Party A to resend the original link (do not refresh/copy the address bar).
     - *`401` Unknown/invalid token*: link is invalid or expired from storage.
     - *Seat already taken (`parties[1].committed === true` or `REVEALING`/`CERTIFIED`/`VOID`)*: warn clearly that this one-time partner seat has already been claimed and ask Party A for a new check if unexpected.
     - *`EXPIRED` / `CANCELLED`*: neutral closed screen.
     - *`terms_hash` / parameter mismatch*: reject immediately as modified/tampered invite link.
   - Displays **Check details** card (`Result`, `Format`, `List limit`, `Expires in`, and trust warning: *"Only accept checks from people you trust..."*).
   - Paste/CSV input + **"Load sample"** + live normalization audit + **"Compare lists"** (disabled when `valid === 0` or `valid > max_items`; never silently truncates) → auto-reveals -> renders shared Result View.

3. **`/why` — Overview, Privacy Model & Security Boundaries:**
   - Concise, scannable explainer ("Why Blind Overlap") covering the problem, browser blinding + decoy padding + commit-before-compare flow, and honest security boundaries aligned with `/verify` and `Caddyfile`. Accessible via the topbar `Why` link (which switches to `target="_blank" rel="noopener"` whenever an active check leave-guard is armed so in-RAM secrets are preserved).

4. **`/verify` — Standalone Offline Verifier & Transparency Note:**
   - Drop (`<= 1 MiB` pre-read size cap) or paste any receipt `.json` (plus optional paste of custom `mldsa65:...` pubkey for self-hosted Redeal instances; defaults to `activePubkey` from `src/crypto/pubkey.ts`). Runs full `ML-DSA-65` + structural verification for both `COMPUTED` and `VOID` `overlap.v1` receipts, labeling the verified trust anchor as `Verified with built-in Blind Overlap (Redeal) key` **only** when the verified key matches the pinned `redeal.dev` default (`sha256:558a6984...`) and otherwise as `Verified with configured key (sha256:...)` (for `VITE_REDEAL_PUBKEY` overrides) or `Verified with custom key (sha256:...)` (when pasted), and displaying metadata, commitments, timing, and outcome. Non-`overlap.v1` receipts (`auction.v1`, `settle.v1`, `flip.v1`) show a clear unsupported-mechanism notice (*"This verifier supports `overlap.v1` receipts only. Run `uvx redeal verify cert.json` for other formats."*).
   - Copyable CLI fallback (`uvx redeal verify cert.json` when verified with the pinned `redeal.dev` default key, or `uvx redeal verify cert.json --pubkey '<verifiedPubkey>'` whenever `VITE_REDEAL_PUBKEY` overrides it or a custom key is used).
   - Concise **3-bullet "Verify It Yourself" & Trust Boundary** card:
     1. Open DevTools → Network → Run the 15s two-tab sample check and confirm request bodies contain only 64-hex tags, commitments, and salts (no domains, no `p0`, no `#fragment`).
     2. Verify any downloaded `cert.json` completely offline with `uvx redeal verify cert.json`.
     3. **Honest trust boundary:** Plaintext lists and `p0` never leave your browser; Redeal sees only blinded 64-hex tags in volatile zeroized RAM during computation, persists deal metadata + signed certificate (`matched_tags` included only in `tags` mode), and the Caddy proxy sees request headers (`Authorization` token) without logging bodies or tokens.

### 6.2 Client-Side CSV Import & Safe Export Rules
- **CSV Import (`src/protocol/csv.ts`):**
  - Reject files `> 5 MiB` before reading to protect browser RAM.
  - Strip UTF-8 BOM (`\uFEFF`), handle CRLF (`\r\n`) and LF, parse RFC 4180 quoted fields (including escaped `""` quotes and commas inside quotes).
  - Auto-detect common column headers (`domain`, `domains`, `website`, `url`, `email`, `emails`, `company`, `name`) to pre-select header checkbox + column; user can override in 1 click.
- **CSV Export (`tags` mode matched items only):**
  - Prefix any cell with `'` if it starts with `\t`, `\r`, or `\n`, or if after stripping leading whitespace its first character is `=`, `+`, `-`, or `@`; then apply RFC 4180 quoting (`"..."` with `""` escaping).

### 6.3 Minimal Repository Layout (Budget `<= 6,500` Formatted App LOC)
```text
├── index.html
├── vite.config.ts              # Local dev proxy matching 7-route /api/v1/* allowlist & caps
├── Caddyfile                   # Production static + 7-route proxy + TLS 1.3 + CSP + redaction
├── public/
│   └── fonts/                  # Self-hosted Inter & IBM Plex Mono .woff2
├── src/
│   ├── main.tsx                # Minimal 4-route router (/, /join/:id, /why, /verify)
│   ├── styles/
│   │   ├── tokens.css          # Color, font, spacing, focus, print tokens
│   │   └── app.css             # Clean layout, responsive 360px rules, @media print
│   ├── crypto/
│   │   ├── jcs.ts              # parseStrictJson (BigInt) + jcsStringify + hex/base64url
│   │   ├── blind.ts            # HKDF pepperKey, HMAC-SHA256, CSPRNG padding, commitment
│   │   ├── pubkey.ts           # Default pinned redeal.dev ML-DSA-65 pubkey + VITE_REDEAL_PUBKEY override
│   │   └── verify.ts           # Offline ML-DSA-65 + COMPUTED/VOID structural verifier
│   ├── protocol/
│   │   ├── normalize.ts        # Pure domains / emails / exact normalizers + dedupe audit
│   │   ├── csv.ts              # Bounded RFC 4180 parser + formula-safe CSV exporter
│   │   ├── terms.ts            # terms_hash builder/verifier + fragment parse/scrub
│   │   └── api.ts              # Typed Redeal /api/v1/* client, long-poll, backoff, restart re-reveal
│   └── ui/
│       ├── Layout.tsx          # Topbar navigation + status + footer
│       ├── ListInputCard.tsx   # Paste/CSV input + sample loader + audit + live blinding preview
│       ├── CreateDealPage.tsx  # / (Party A configure -> seal -> wait -> result)
│       ├── JoinDealPage.tsx    # /join/:dealId (Party B consent terms -> seal -> wait -> result)
│       ├── WhyPage.tsx         # /why product philosophy & honest security boundaries
│       ├── ResultView.tsx      # Verified verdict, matches table, receipt/print, VOID/EXPIRED, wipe
│       └── VerifyPage.tsx      # /verify standalone receipt dropzone + trust-boundary guide
├── tests/
│   ├── unit/                   # Vitest: jcs, vectors, normalize, csv, blind, terms, verify
│   └── e2e/                    # Playwright 2-context E2E + automated zero-leak wire assertion
└── scripts/
    └── check.sh                # Format, typecheck, pinned pubkey sha256 check, unit tests
```

---

## 7. Test & Acceptance Plan

1. **Redeal Vector Parity (CI / Vitest):**
   - `vectors/jcs-torture.json`: `parseStrictJson` rejects every `ok: false` case (including `u64::MAX+1`, floats, duplicate keys, lone surrogates, non-RFC whitespace, depth `> 64`), and `jcsStringify(parseStrictJson(raw))` matches every `ok: true` case's `jcs` byte-for-byte.
   - `vectors/overlap_v1.json`: commitment helper using `"aa" * 32` fixed test salt reproduces `parties[].commitment` byte-for-byte across all 9 cases (including 1,000-item case).
   - `vectors/kms-smoke.json`: `@noble/post-quantum@0.8.0` `ml_dsa65.verify` passes against pinned `redeal.dev` pubkey (asserted against `sha256:558a69843481afe8db71f05fefeccd6c846a9a0bd079de5c987f74bffd6a7159`) and fails on 1-byte payload/signature mutation.
   - Structural verifier unit tests for `overlap.v1` `COMPUTED` (`exists`, `count`, `tags`) and `VOID` (1-flaker, 2-flaker, rejected unknown keys, rejected bad tag ordering).
2. **Unit Tests:**
   - Normalization (`domains` IDN/ports/paths/IP rejection, `emails` NFKC/no-Gmail-stripping, `exact` whitespace collapse, dedupe first-seen).
   - CSV parser (quoted commas, `""`, CRLF, BOM, `> 5 MiB` rejection) & formula-injection export escaping (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, leading spaces).
   - `terms_hash` mismatch & malformed `#fragment` rejection.
3. **Two-Context Playwright E2E Suite (against local Redeal `server --dev-insecure-signer` with `VITE_REDEAL_PUBKEY` set from `GET /v1/status` `current_pubkey`):**
   - Full `exists`, `count`, and `tags` flows between Party A (`/`) and Party B (`/join/:id`), plus 1,000-item check (`> 64 KiB` reveal payload exercising the `128 KiB` `/reveal` cap).
   - Tamper rejection: mutated `#n`, mutated `#p`, or modified `max_items` rejected via `terms_hash` before any `POST /commit`.
   - `VOID` test (Party A abandons; Party B abandons) confirming UI renders actual `void_flakers` label(s) and valid downloadable `VOID` cert.
   - `/verify` upload/paste of both `COMPUTED` and `VOID` certs, plus `360px` mobile viewport overflow check and `@media print` smoke check.
   - **Mandatory Automated Zero-Leak & Zero-Storage Gate:** Intercept every HTTP request from both browser contexts and assert **zero** plaintext domains/emails/items, **zero** `p0`, **zero** literal `#fragment` strings, and **zero** external origins appear in any URL, query string, header, or body. Also assert `new URL(page.url()).hash === ""` immediately after `/join/:id` mount, `document.cookie === ""`, `localStorage.length === 0`, and `sessionStorage.length === 0` across both contexts, and verify **"Wipe Browser Memory"** on Party B navigates cleanly to `/` without error.
