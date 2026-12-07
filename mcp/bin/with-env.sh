#!/usr/bin/env bash
# Usage: with-env.sh /path/to/.env.local command [args...]
# Loads the file into the environment of the child only. Prints nothing, so no value is echoed.
set -euo pipefail
envfile="${1:?usage: with-env.sh /path/to/.env.local command [args...]}"
shift
[ -r "$envfile" ] || { echo "with-env: cannot read env file" >&2; exit 2; }
set -a
# shellcheck disable=SC1090
. "$envfile" >/dev/null 2>&1
set +a
exec "$@"
