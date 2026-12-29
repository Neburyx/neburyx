#!/usr/bin/env bash
# Copies the built documentation (docs-site/build/) into neburyx/docs/ of the website repository and pushes it.
# Usage: docs-site/publish.sh <address of the website repository>
set -euo pipefail
cd "$(dirname "$0")/.."
test -f docs-site/build/index.html || { echo 'Nothing is built. Run the strict build first.' >&2; exit 1; }

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
git clone --quiet --depth 1 "$1" "$out"
mkdir -p "$out/neburyx/docs"
rsync --archive --delete docs-site/build/ "$out/neburyx/docs/"

git -C "$out" config user.name "$(git log -1 --format=%an)"
git -C "$out" config user.email "$(git log -1 --format=%ae)"
git -C "$out" add --all neburyx/docs
if git -C "$out" diff --cached --quiet; then echo 'No change to publish.'; exit 0; fi
git -C "$out" commit --quiet --message 'Update the documentation'
git -C "$out" push --quiet origin HEAD:main
echo 'Published.'
