#!/usr/bin/env bash
# Installs the workflow linters into /usr/local/bin: actionlint, with shellcheck for its run:
# scripts, and zizmor for security problems. The dev container (post-create.sh) and CI's "Lint
# workflows" job both use this, so they run the same versions.
#
# Pinned, and each archive is checked before it is unpacked: actionlint against its release's
# checksums; shellcheck and zizmor, whose releases publish none, against the SHA-256s below.
# zizmor's were checked against its GitHub build attestations when pinned (gh attestation verify
# <file> -R zizmorcore/zizmor); shellcheck's are what its release served when pinned.
# It never runs what it downloads (CI runs the linters in a sandbox, see ci.yml).
set -euo pipefail

ACTIONLINT_VERSION=1.7.12
SHELLCHECK_VERSION=0.12.0
ZIZMOR_VERSION=1.33.1

case "$(dpkg --print-architecture)" in
  amd64)
    actionlint_arch=amd64 shellcheck_arch=x86_64 zizmor_arch=x86_64
    shellcheck_sha=28827970d4166f58329182a0593f506ea54b40e34f18414ff43392baff9dc754
    zizmor_sha=3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43 ;;
  arm64)
    actionlint_arch=arm64 shellcheck_arch=aarch64 zizmor_arch=aarch64
    shellcheck_sha=ce1d8583a588c1065afc6808ee2d80746d463228323281e625300b3c5df35491
    zizmor_sha=aa487c792a7cbbe86e4f8dccd3b66de33b3b51813c090aaa0842d7ea08a3fc35 ;;
  *)
    echo "No workflow linters for $(dpkg --print-architecture)." >&2
    exit 1 ;;
esac

# The version a tool reports, or nothing if it isn't installed. (Not piped into grep -q: under
# pipefail that can fail at random.)
version() { "$@" 2>/dev/null || true; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if ! grep -qx "$ACTIONLINT_VERSION" <<< "$(version actionlint -version)"; then
  base="https://github.com/rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION"
  file="actionlint_${ACTIONLINT_VERSION}_linux_${actionlint_arch}.tar.gz"
  curl -fsSL -o "$tmp/$file" "$base/$file"
  curl -fsSL -o "$tmp/sums" "$base/actionlint_${ACTIONLINT_VERSION}_checksums.txt"
  (cd "$tmp" && grep " $file\$" sums | sha256sum -c -)
  tar -xzf "$tmp/$file" -C "$tmp" actionlint
  sudo install -m 0755 "$tmp/actionlint" /usr/local/bin/actionlint
fi

if ! grep -qx "version: $SHELLCHECK_VERSION" <<< "$(version shellcheck --version)"; then
  file="shellcheck-v$SHELLCHECK_VERSION.linux.$shellcheck_arch.tar.xz"
  curl -fsSL -o "$tmp/$file" "https://github.com/koalaman/shellcheck/releases/download/v$SHELLCHECK_VERSION/$file"
  echo "$shellcheck_sha  $tmp/$file" | sha256sum -c -
  tar -xJf "$tmp/$file" -C "$tmp" "shellcheck-v$SHELLCHECK_VERSION/shellcheck"
  sudo install -m 0755 "$tmp/shellcheck-v$SHELLCHECK_VERSION/shellcheck" /usr/local/bin/shellcheck
fi

if ! grep -qx "zizmor $ZIZMOR_VERSION" <<< "$(version zizmor --version)"; then
  file="zizmor-$zizmor_arch-unknown-linux-gnu.tar.gz"
  curl -fsSL -o "$tmp/$file" "https://github.com/zizmorcore/zizmor/releases/download/v$ZIZMOR_VERSION/$file"
  echo "$zizmor_sha  $tmp/$file" | sha256sum -c -
  tar -xzf "$tmp/$file" -C "$tmp" zizmor
  sudo install -m 0755 "$tmp/zizmor" /usr/local/bin/zizmor
fi
