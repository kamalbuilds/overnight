#!/bin/sh
# Copies the contracts under audit into this crate, unchanged except that
# test_fund becomes a module. Run before "cargo test" to audit the current code.
set -eu
cd "$(dirname "$0")"
cp ../../contracts/desk/src/lib.rs src/lib.rs
sed -e '/^#!\[no_std\]/d' -e '/^#\[cfg(test)\]/d' -e '/^mod test;/d' -e 's|^//! |// |' ../../contracts/test_fund/src/lib.rs > src/test/fund.rs
shasum -a 256 ../../contracts/desk/src/lib.rs ../../contracts/test_fund/src/lib.rs
