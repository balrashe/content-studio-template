#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

project_root="$(cd "${script_dir}/.." && pwd)"
cd "${project_root}"

# Accepts GNU duration strings (30, 30s, 3m, 1h) and returns whole seconds.
to_seconds() {
  local value="$1" number="${1%[smh]}" unit="${1: -1}"
  case "${unit}" in
    s) printf '%s' "${number}" ;;
    m) printf '%s' "$(( number * 60 ))" ;;
    h) printf '%s' "$(( number * 3600 ))" ;;
    *) printf '%s' "${value}" ;;
  esac
}

# GNU coreutils ships `timeout`; macOS does not, and Homebrew installs it as `gtimeout`.
# Fall back to a bash watchdog so the build stays bounded everywhere instead of refusing to
# run at all. Without this the script exited 69 on macOS and `npm run build` never built.
run_bounded() {
  local limit kill_after
  limit="$(to_seconds "$1")"
  kill_after="$(to_seconds "$2")"
  shift 2

  local runner
  runner="$(command -v timeout || command -v gtimeout || true)"
  if [[ -n "${runner}" ]]; then
    "${runner}" --signal=TERM --kill-after="${kill_after}s" "${limit}s" "$@"
    return $?
  fi

  "$@" &
  local child=$!
  ( sleep "${limit}"; kill -TERM "${child}" 2>/dev/null || true
    sleep "${kill_after}"; kill -KILL "${child}" 2>/dev/null || true ) &
  local watchdog=$!

  local status=0
  wait "${child}" || status=$?
  kill -TERM "${watchdog}" 2>/dev/null || true
  wait "${watchdog}" 2>/dev/null || true
  return "${status}"
}

vinext="${project_root}/node_modules/.bin/vinext"
if [[ ! -x "${vinext}" ]]; then
  echo "vinext is unavailable. Run npm i before building." >&2
  exit 69
fi

echo "Running bounded vinext build..."
run_bounded "${BUILD_TIMEOUT:-3m}" "${BUILD_KILL_AFTER:-10s}" "${vinext}" build
