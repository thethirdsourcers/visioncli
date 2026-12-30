#!/bin/sh
# Builds the TinyASR speech-to-text helper (overlay/helpers/tinyasr) into overlay/helpers/tinyasr/.build:
# tinyasr-server and models/ (about 40 MB, bundled in the app). Needs Rust 1.85+ (rustup.rs). Apple Silicon only.
set -e
cd "$(dirname "$0")/../overlay/helpers/tinyasr"
[ "$(uname -m)" = "arm64" ] || { echo "TinyASR helper: Apple Silicon only, skipping."; exit 0; }
command -v cargo >/dev/null || { echo "TinyASR helper: cargo not found (install Rust from rustup.rs), skipping."; exit 0; }
# One commit for the library and the models: a library version only reads its own model format.
TINYASR_COMMIT=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
STAMP="$TINYASR_COMMIT $(shasum beam-guard.patch | cut -d' ' -f1)"
if [ "$(cat vendor/stamp 2>/dev/null)" != "$STAMP" ]; then
  rm -rf vendor .build/models
  # Only the source and the models used: the whole repository is over 1 GB.
  git init -q vendor/tinyasr
  (
    cd vendor/tinyasr
    git remote add origin https://github.com/dkaraush/tinyasr.git
    git config remote.origin.promisor true
    git config remote.origin.partialclonefilter blob:none
    git sparse-checkout set --no-cone /src/ /Cargo.toml /LICENSE /models/en-es-it-pt.tzf.gz /models/silero_vad.onnx.gz
    git fetch -q --depth 1 --filter=blob:none origin "$TINYASR_COMMIT"
    git checkout -q FETCH_HEAD
    git apply ../../beam-guard.patch # upstream issue 91; drop it once pull request 92 is in the pinned commit
  )
  mkdir -p .build/models
  for f in en-es-it-pt.tzf silero_vad.onnx; do gunzip -c "vendor/tinyasr/models/$f.gz" > ".build/models/$f"; done
  cp vendor/tinyasr/LICENSE NOTICE .build/models/
  echo "$STAMP" > vendor/stamp
fi
MACOSX_DEPLOYMENT_TARGET=13.0 cargo build -q --release --locked --target-dir .build/target
cp .build/target/release/tinyasr-server .build/tinyasr-server
echo "Built $PWD/.build/tinyasr-server"
