#!/bin/zsh
# Double-click to start JARVIS. Installs components on first run, starts the
# local service and opens the app in your browser. Close this window to stop.
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then
  echo
  echo '  JARVIS needs Node.js (free). Download the LTS installer from'
  echo '  https://nodejs.org/ , install it, then double-click this file again.'
  echo
  read -r '?Press Enter to close.'
  exit 1
fi
node scripts/launch.js
status=$?
if [[ $status -ne 0 ]]; then
  echo
  read -r '?Press Enter to close.'
fi
exit $status
