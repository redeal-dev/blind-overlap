#!/usr/bin/env bash
# Format hygiene, typecheck, pinned pubkey sha256 check, invariant guards, LOC budget, and unit tests.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Format hygiene"
python3 - <<'PY'
import pathlib, sys
bad = []
roots = ["src", "tests", "scripts", "vite.config.ts", "playwright.config.ts", "index.html", "Caddyfile", "package.json"]
files = []
for r in roots:
    p = pathlib.Path(r)
    if p.is_dir():
        files += [f for f in p.rglob("*") if f.is_file() and f.suffix in {".ts", ".tsx", ".css", ".sh", ".mjs"}]
    elif p.exists():
        files.append(p)
for f in files:
    data = f.read_bytes()
    if b"\r" in data:
        bad.append(f"{f}: CRLF line endings")
    if not data.endswith(b"\n"):
        bad.append(f"{f}: missing final newline")
    text = data.decode("utf-8")
    for i, line in enumerate(text.splitlines(), 1):
        if line.rstrip() != line:
            bad.append(f"{f}:{i}: trailing whitespace")
    if f.suffix in {".ts", ".tsx", ".css"} and "\t" in text:
        bad.append(f"{f}: tab indentation")
    if f.parts and f.parts[0] == "src" and f.suffix in {".ts", ".tsx", ".css"}:
        for i, line in enumerate(text.splitlines(), 1):
            if str(f) == "src/crypto/pubkey.ts" and line.startswith("export const PINNED_PUBKEY = "):
                continue
            if len(line) > 180:
                bad.append(f"{f}:{i}: line length {len(line)} > 180 (avoid golf-packing)")
if bad:
    print("\n".join(bad), file=sys.stderr)
    sys.exit(1)
print(f"format ok ({len(files)} files)")
PY

echo "==> Typecheck"
npx tsc --noEmit

echo "==> Pinned redeal.dev pubkey sha256 check"
node --input-type=module - <<'JS'
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const expected = "sha256:558a69843481afe8db71f05fefeccd6c846a9a0bd079de5c987f74bffd6a7159";
const key = readFileSync("vectors/redeal.dev.pubkey", "utf8").trim();
if (!/^mldsa65:[0-9a-f]{3904}$/.test(key)) throw new Error("vectors/redeal.dev.pubkey format mismatch");
const fp = "sha256:" + createHash("sha256").update(Buffer.from(key.slice(8), "hex")).digest("hex");
if (fp !== expected) throw new Error("pubkey fingerprint mismatch: " + fp);
const src = readFileSync("src/crypto/pubkey.ts", "utf8");
if (!src.includes(`"${key}"`) || !src.includes(expected)) throw new Error("src/crypto/pubkey.ts pinned key/fingerprint is out of sync");
console.log("pinned pubkey ok:", fp);
JS

echo "==> Security invariant guards"
if grep -rnE "innerHTML|dangerouslySetInnerHTML|JSON\.parse|eval\(|new Function|localStorage|sessionStorage|document\.cookie" src; then
  echo "Forbidden DOM/JSON/storage sink found in src/" >&2
  exit 1
fi
echo "invariant guards ok"

echo "==> App LOC budget (src/ formatted TS/TSX/CSS <= 6500)"
loc=$(find src -type f \( -name "*.ts" -o -name "*.tsx" -o -name "*.css" \) -print0 | xargs -0 cat | wc -l | tr -d ' ')
echo "app src LOC: $loc / 6500"
if [ "$loc" -gt 6500 ]; then
  echo "App LOC budget exceeded" >&2
  exit 1
fi

echo "==> Unit tests"
npx vitest run
