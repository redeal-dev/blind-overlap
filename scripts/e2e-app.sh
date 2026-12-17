#!/usr/bin/env bash
# Boots the production build for Playwright E2E, injecting the local Redeal dev signer pubkey
# from the running server's /v1/status (never a secret; the dev signer is deterministic).
set -euo pipefail
cd "$(dirname "$0")/.."

REDEAL_URL="${REDEAL_E2E_URL:-http://127.0.0.1:18080}"
APP_PORT="${E2E_APP_PORT:-4173}"
export REDEAL_UPSTREAM="${REDEAL_E2E_UPSTREAM:-$REDEAL_URL}"

PUB=""
for _ in $(seq 1 100); do
  STATUS="$(curl -fsS "$REDEAL_URL/v1/status" 2>/dev/null || true)"
  PUB="$(printf '%s' "$STATUS" | sed -n 's/.*"current_pubkey":"\([^"]*\)".*/\1/p')"
  if [ -n "$PUB" ]; then
    break
  fi
  sleep 0.2
done

if [ -z "$PUB" ]; then
  echo "Redeal dev server did not become ready at $REDEAL_URL" >&2
  exit 1
fi

VITE_REDEAL_PUBKEY="$PUB" npx vite build
exec npx vite preview --host 127.0.0.1 --port "$APP_PORT" --bypass-lock
