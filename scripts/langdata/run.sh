#!/usr/bin/env bash
# Runs the language-data export from cron (installed by the deploy workflow).
#   run.sh           publish run, every 15 minutes
#   run.sh --check   nightly "unpublished changes" check
# Output goes to langdata-state/export.log, next to (not inside) public_html.
#
# No `set -u`: nvm.sh is not nounset-safe and would leave node off the PATH.

APP_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
STATE_DIR="${LANGDATA_STATE_DIR:-$(cd "$APP_DIR/../.." && pwd)/langdata-state}"
mkdir -p "$STATE_DIR"
LOG="$STATE_DIR/export.log"

# Keep the log small.
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 1048576 ]; then
  tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

export NVM_DIR="$HOME/.nvm"
# shellcheck disable=SC1091
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

cd "$APP_DIR" || exit 1
node scripts/langdata/export.js "$@" >> "$LOG" 2>&1
