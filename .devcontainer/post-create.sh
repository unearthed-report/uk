#!/usr/bin/env bash
# Runs once when the dev container is created.
set -euo pipefail

# Docker creates the named config volume root-owned on first use; hand it to the dev user.
sudo mkdir -p /home/vscode/.claude
sudo chown -R "$(id -u):$(id -g)" /home/vscode/.claude

# Install project dependencies once the project has them.
# Always from the lockfile, never a fresh resolve, and without install scripts (.npmrc).
npm ci

# Browser + system libs for Playwright smoke tests, once Playwright is a dependency.
if [ -f package.json ] && grep -q '"@playwright/test"' package.json; then
  npx playwright install --with-deps chromium
fi

# OpenTofu for infra/ (the same version as .github/workflows/infra.yml), checked against its sums.
TOFU_VERSION=$(sed -n 's/^  TOFU_VERSION: //p' .github/workflows/infra.yml)
if [ -n "$TOFU_VERSION" ] && ! grep -q "v$TOFU_VERSION" <<< "$(tofu version 2>/dev/null || true)"; then
  tmp=$(mktemp -d)
  base="https://github.com/opentofu/opentofu/releases/download/v$TOFU_VERSION"
  file="tofu_${TOFU_VERSION}_linux_$(dpkg --print-architecture).tar.gz"
  curl -fsSL -o "$tmp/$file" "$base/$file"
  curl -fsSL -o "$tmp/sums" "$base/tofu_${TOFU_VERSION}_SHA256SUMS"
  (cd "$tmp" && grep " $file\$" sums | sha256sum -c -)
  tar -xzf "$tmp/$file" -C "$tmp" tofu
  sudo install -m 0755 "$tmp/tofu" /usr/local/bin/tofu
  rm -rf "$tmp"
fi

# Workflow linters (npm run lint:workflows), pinned and checked; CI installs the same ones.
bash scripts/install-workflow-linters.sh

echo "node $(node --version), npm $(npm --version), $(tofu version | head -1)"
