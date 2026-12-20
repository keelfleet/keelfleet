#!/usr/bin/env bash
# Q04: installs the package a release carries (npm pack) into an empty folder, starts it from there, checks that it answers,
# and stops it. Usage: bash scripts/package-check.sh [package.tgz]
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
server=
trap '[ -z "$server" ] || kill "$server" 2>/dev/null || true; rm -rf "$work"' EXIT
fail() { echo "FAILED: $*" >&2; [ ! -f "$work/log" ] || sed 's/token=[^ ]*/token=…/g' "$work/log" >&2; exit 1; }

if [ $# -gt 0 ]; then tgz=$(cd "$(dirname "$1")" && pwd)/$(basename "$1"); else (cd "$repo" && npm pack --silent --pack-destination "$work" >/dev/null); tgz=$(ls "$work"/*.tgz); fi
if tar -tzf "$tgz" | grep -E '^package/(test|docs|\.github|\.claude|\.keelfleet|CLAUDE\.md|\.env)'; then fail 'the package has files that do not belong in it'; fi
mkdir "$work/app"; cd "$work/app"; npm init -y >/dev/null; npm install --silent --no-audit --no-fund "$tgz"
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
KEELFLEET_DATA="$work/data" KEELFLEET_PORT="$port" node node_modules/keelfleet-agents/server.js > "$work/log" 2>&1 & server=$!
for _ in $(seq 1 60); do
  if curl -fsS --max-time 5 "http://127.0.0.1:$port/health" >/dev/null 2>&1; then
    curl -fsS --max-time 5 "http://127.0.0.1:$port/" | grep -q 'app.js' || fail 'the dashboard is not in the package'
    [ -x node_modules/.bin/crew ] || fail 'crew is not installed'; echo 'Package check passed.'; exit 0
  fi
  kill -0 "$server" 2>/dev/null || fail 'the server exited'; sleep 0.5
done
fail 'no answer within 30 seconds'
