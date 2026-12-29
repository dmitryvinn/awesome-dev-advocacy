#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  weekly) timeout=25 retries=1 concurrency=10 ;;
  monthly) timeout=40 retries=2 concurrency=6 ;;
  *) echo "Expected weekly or monthly" >&2; exit 1 ;;
esac

version=0.24.2
archive=lychee-x86_64-unknown-linux-gnu
checksum=1f4e0ef7f6554a6ed33dd7ac144fb2e1bbed98598e7af973042fc5cd43951c9a
tool_dir=$(mktemp -d "${RUNNER_TEMP:?}/lychee.XXXXXX")
curl --fail --silent --show-error --location --retry 3 --max-time 90 \
  "https://github.com/lycheeverse/lychee/releases/download/lychee-v${version}/${archive}.tar.gz" \
  --output "$tool_dir/archive.tar.gz"
echo "$checksum  $tool_dir/archive.tar.gz" | sha256sum --check
tar -xzf "$tool_dir/archive.tar.gz" --directory "$tool_dir" --strip-components=1 "$archive/lychee"

# Exit 2 denotes findings. Setup, parsing and runtime failures must stay red.
status=0
"$tool_dir/lychee" --no-progress --exclude-all-private --accept '200..=299' \
  --user-agent 'Mozilla/5.0 (compatible; Awesome-Dev-Advocacy-Link-Checker/1.0; +https://github.com/dmitryvinn/awesome-dev-advocacy)' \
  --timeout "$timeout" --max-retries "$retries" --max-concurrency "$concurrency" \
  --format json --output "$RUNNER_TEMP/links.json" README.md || status=$?
if [[ $status != 0 && $status != 2 ]]; then exit "$status"; fi
test -s "$RUNNER_TEMP/links.json"
