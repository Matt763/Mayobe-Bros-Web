#!/usr/bin/env bash
# One command for the owner: asks for the Google OAuth client ID and secret (typed or pasted, hidden), then runs
# google-gsc-auth.mjs, which prints an address to open and, at the end, the refresh token ONCE.
# Nothing is written to a file. Works from any folder and any shell (it starts its own bash).
#
#   bash cms-worker/scripts/google-gsc-login.sh
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$HOME/tools/node/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Node was not found. Install it or add it to PATH, then run this again." >&2
  exit 1
fi
read -r -s -p "Client ID (paste, then press Enter): " GOOGLE_GSC_CLIENT
echo
read -r -s -p "Client secret (paste, then press Enter): " GOOGLE_GSC_SECRET
echo
# a pasted value may carry a space, a tab or a line break at its end
GOOGLE_GSC_CLIENT="$(printf '%s' "$GOOGLE_GSC_CLIENT" | tr -d '[:space:]')"
GOOGLE_GSC_SECRET="$(printf '%s' "$GOOGLE_GSC_SECRET" | tr -d '[:space:]')"
if [ -z "$GOOGLE_GSC_CLIENT" ] || [ -z "$GOOGLE_GSC_SECRET" ]; then
  echo "The client ID or the secret was empty. Run this again and paste both." >&2
  exit 1
fi
case "$GOOGLE_GSC_CLIENT" in
  *.apps.googleusercontent.com) ;;
  *) echo "The client ID should end with .apps.googleusercontent.com. Check what you pasted." >&2; exit 1 ;;
esac
export GOOGLE_GSC_CLIENT GOOGLE_GSC_SECRET
exec node "$here/google-gsc-auth.mjs"
