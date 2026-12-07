#!/usr/bin/env bash
# The Python SDK's offline tests (sdk/python/README.md). The SDK is stdlib-only, so python3 is the
# only requirement; a machine without it skips loudly instead of failing the whole `npm test`.
set -euo pipefail
if ! command -v python3 >/dev/null 2>&1; then
  echo "SKIPPED: sdk/python tests not run because python3 is not installed." >&2
  exit 0
fi
exec python3 -I -m unittest discover -s sdk/python/tests
