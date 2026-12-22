#!/bin/sh
# Compiles the modem to WebAssembly and writes web/modem.js.
# Needs: rustup target add wasm32-unknown-unknown
set -e
cd "$(dirname "$0")/../.."
RUSTFLAGS="-C target-feature=+simd128" cargo build --locked --release --target wasm32-unknown-unknown -p xara-web
out=crates/xara-web/web/modem.js
{
  printf '/* xara modem compiled to WebAssembly. Source: https://github.com/NR5P/xara\n\n'
  cat LICENSE
  printf '\nIncludes rustfft, num-complex, miniz_oxide and their dependencies (MIT / Apache-2.0).\n*/\nself.XARA_WASM="'
  base64 < "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/xara_web.wasm" | tr -d '\n'
  printf '";\n'
} > "$out"
echo "wrote $out"
