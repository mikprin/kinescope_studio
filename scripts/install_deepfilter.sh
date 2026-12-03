#!/usr/bin/env bash
# Ставит нейросетевой шумодав DeepFilterNet3 (готовый статический бинарник, Rust не нужен)
# в tools/bin/deep-filter. Версия и sha256 зафиксированы; бинарник в git не кладётся.
#   scripts/install_deepfilter.sh
set -euo pipefail

VER=0.5.6
SHA=70775e251eee44c0f2451a1e833326cf8bcbbe304d3e7cd12851e6fce72ef7da   # x86_64-unknown-linux-musl
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DST="$ROOT/tools/bin/deep-filter"

[ "$(uname -sm)" = "Linux x86_64" ] || { echo "error: бинарник зафиксирован только под Linux x86_64" >&2; exit 1; }
mkdir -p "$ROOT/tools/bin"
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
curl -fsSL -o "$tmp" \
  "https://github.com/Rikorose/DeepFilterNet/releases/download/v$VER/deep-filter-$VER-x86_64-unknown-linux-musl"
echo "$SHA  $tmp" | sha256sum -c --quiet
install -m 755 "$tmp" "$DST"
"$DST" --version
