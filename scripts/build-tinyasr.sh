#!/bin/sh
# Builds the TinyASR speech-to-text helper (overlay/helpers/tinyasr), about 40 MB with its models, bundled in the app:
#   macOS (Apple Silicon)   into overlay/helpers/tinyasr/.build: tinyasr-server and models/
#   Linux, Windows          into app/resources/tinyasr, all in one folder.  sh scripts/build-tinyasr.sh [x64|arm64]
# Needs Rust 1.85+ (rustup.rs).
set -e
cd "$(dirname "$0")/../overlay/helpers/tinyasr"
ARCH="${1:-$(uname -m)}"
case "$ARCH" in x64 | x86_64 | amd64) CPU=x86_64 ;; *) CPU=aarch64 ;; esac
case "$(uname -s)" in
  Darwin) TARGET=""; [ "$(uname -m)" = "arm64" ] || { echo "TinyASR helper: Apple Silicon only, skipping."; exit 0; } ;;
  Linux) TARGET="$CPU-unknown-linux-musl" ;; # static: runs on any distribution, however old its C library
  *) TARGET="$CPU-pc-windows-msvc" ;;
esac
OUT="$PWD/../../../app/resources/tinyasr"
[ -z "$TARGET" ] || rm -rf "$OUT" # never package another arch's build
command -v cargo >/dev/null || { echo "TinyASR helper: cargo not found (install Rust from rustup.rs), skipping."; exit 0; }
# One commit for the library and the models: a library version only reads its own model format.
TINYASR_COMMIT=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
STAMP="$TINYASR_COMMIT $(git hash-object --no-filters beam-guard.patch)"
if [ "$(cat vendor/stamp 2>/dev/null)" != "$STAMP" ]; then
  rm -rf vendor .build/models
  # Only the source and the models used: the whole repository is over 1 GB.
  git init -q vendor/tinyasr
  (
    cd vendor/tinyasr
    git remote add origin https://github.com/dkaraush/tinyasr.git
    git config core.autocrlf false
    git config remote.origin.promisor true
    git config remote.origin.partialclonefilter blob:none
    # Through stdin: Git Bash turns arguments that start with / into Windows paths.
    printf '%s\n' /src/ /Cargo.toml /LICENSE /models/en-es-it-pt.tzf.gz /models/silero_vad.onnx.gz | git sparse-checkout set --no-cone --stdin
    git fetch -q --depth 1 --filter=blob:none origin "$TINYASR_COMMIT"
    git checkout -q FETCH_HEAD
    git apply ../../beam-guard.patch # upstream issue 91; drop it once pull request 92 is in the pinned commit
  )
  mkdir -p .build/models
  for f in en-es-it-pt.tzf silero_vad.onnx; do gunzip -c "vendor/tinyasr/models/$f.gz" > ".build/models/$f"; done
  cp vendor/tinyasr/LICENSE NOTICE .build/models/
  echo "$STAMP" > vendor/stamp
fi
# The helper has to transcribe a short recording here, or it isn't packaged.
check() {
  said="$("$1" "$2" check.wav)" || true
  case "$said" in *"settings page"*) echo "TinyASR check: $said" ;; *) echo "TinyASR helper doesn't work here: $said" >&2; exit 1 ;; esac
}
if [ -z "$TARGET" ]; then
  MACOSX_DEPLOYMENT_TARGET=13.0 cargo build -q --release --locked --target-dir .build/target
  cp .build/target/release/tinyasr-server .build/tinyasr-server
  check .build/tinyasr-server .build/models
  echo "Built $PWD/.build/tinyasr-server"
  exit 0
fi
rustup target add "$TARGET"
case "$TARGET" in
  *musl) FLAGS="-C linker=rust-lld"; EXE="" ;;
  *) FLAGS="-C target-feature=+crt-static"; EXE=.exe ;; # no Visual C++ runtime needed
esac
RUSTFLAGS="$FLAGS" cargo build -q --release --locked --target "$TARGET" --target-dir .build/target
mkdir -p "$OUT"
cp ".build/target/$TARGET/release/tinyasr-server$EXE" .build/models/* "$OUT/"
if [ -z "$1" ] || [ "$(node -p process.arch)" = "$1" ]; then check "$OUT/tinyasr-server$EXE" "$OUT"; fi
echo "Built $TARGET into app/resources/tinyasr"
