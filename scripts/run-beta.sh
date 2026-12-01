#!/usr/bin/env bash
#
# run-beta.sh — launch a BETA Conclave isolated from a production instance.
#
# Conclave's data dir (~/.conclave) and tmux socket (-L conclave) are process-wide
# and shared by every instance on the machine. The code now DEFAULTS to that
# production layout on port 3000 (safe for master / existing installs), so a beta
# build no longer isolates itself automatically — this wrapper opts it in:
#
#   CONCLAVE_INSTANCE=beta  → data dir ~/.conclave-beta + tmux socket conclave-beta
#   CONCLAVE_PORT=5000      → listen on 5000 instead of 3000
#
# Result: the beta runs side-by-side with prod and can never discover/attach to
# prod's live tmux sessions or clobber prod's state.json. Override either var to
# run additional named instances, e.g. CONCLAVE_INSTANCE=foo CONCLAVE_PORT=5050.
#
# Usage:  ./scripts/run-beta.sh [extra `conclave web` flags]
# Build first (the beta runs the compiled dist):  npm run build

set -euo pipefail

export CONCLAVE_INSTANCE="${CONCLAVE_INSTANCE:-beta}"
export CONCLAVE_PORT="${CONCLAVE_PORT:-5000}"

DIST="$(cd "$(dirname "$0")/.." && pwd)/dist/index.js"
if [ ! -f "$DIST" ]; then
  echo "dist not found at $DIST — run 'npm run build' first." >&2
  exit 1
fi

echo "Starting beta Conclave: instance='$CONCLAVE_INSTANCE' (~/.conclave-$CONCLAVE_INSTANCE, -L conclave-$CONCLAVE_INSTANCE) on port $CONCLAVE_PORT"
exec node "$DIST" web "$@"
