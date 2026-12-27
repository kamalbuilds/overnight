#!/usr/bin/env bash
# Builds Spiko's own Stellar contracts, unmodified, at a pinned commit, in a clone
# outside this repository. Their code is not committed here; only the built wasm is
# copied into the gitignored target/spiko/ for the tests and the demo.
# Their repo has no lockfile, so scripts/spiko.Cargo.lock pins the dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
export PATH="/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:$PATH" RUSTUP_TOOLCHAIN=1.101.0
REPO=https://github.com/spiko-tech/stellar-contracts
COMMIT=60b7110
DIR=${SPIKO_DIR:-$HOME/.cache/overnight/spiko-stellar-$COMMIT}

if [ ! -d "$DIR/.git" ]; then
  mkdir -p "$(dirname "$DIR")"
  timeout 300 git clone --quiet "$REPO" "$DIR"
fi
git -C "$DIR" checkout --quiet "$COMMIT"
[ -z "$(git -C "$DIR" status --porcelain --untracked-files=no)" ] || { echo "FAIL: $DIR is modified" >&2; exit 1; }
if [ -f scripts/spiko.Cargo.lock ]; then cp scripts/spiko.Cargo.lock "$DIR/Cargo.lock"; fi

(cd "$DIR" && CARGO_TARGET_DIR="$DIR/target" timeout 900 stellar contract build >"$DIR/build.log" 2>&1) ||
  { tail -30 "$DIR/build.log" >&2; exit 1; }
[ -f scripts/spiko.Cargo.lock ] || cp "$DIR/Cargo.lock" scripts/spiko.Cargo.lock

mkdir -p target/spiko
for n in token permission_manager; do
  cp "$DIR/target/wasm32v1-none/release/$n.wasm" "target/spiko/$n.wasm"
  echo "$n $(shasum -a 256 "target/spiko/$n.wasm" | cut -d' ' -f1)"
done
echo "source $REPO @ $(git -C "$DIR" rev-parse HEAD)"
