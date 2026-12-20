#!/usr/bin/env bash
# Runs the install steps from the README's Quick start exactly as written, then checks that the server answers on
# its port and stops. CI runs this on clean machines. The README clones the published repository and picks its
# latest release; here git is told to clone this checkout instead, tagged as the newest release in a copy.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
port=${KEELFLEET_PORT:-4777}
work=$(mktemp -d)
server=
stop() { if [ -n "$server" ]; then kill -- "-$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; server=; fi; }
trap 'stop; rm -rf "$work"' EXIT
fail() { echo "FAILED: $*" >&2; [ ! -f "$work/server.log" ] || sed 's/token=[^ ]*/token=…/g' "$work/server.log" >&2; exit 1; }
answers() { curl -fsS --max-time 5 "http://127.0.0.1:$port/health" 2>/dev/null; }

# The first bash block under "## Quick start".
awk '/^## Quick start/ {on=1} on && /^```bash/ {code=1; next} code && /^```/ {exit} code' "$repo/README.md" > "$work/steps.sh"
[ "$(tail -n 1 "$work/steps.sh")" = "npm start" ] || fail 'the Quick start steps must end with "npm start"'
url=$(sed -n 's/^git clone \([^ ]*\).*/\1/p' "$work/steps.sh")
[ -n "$url" ] || fail 'no "git clone" step in the README'
if answers >/dev/null; then fail "something already answers on port $port"; fi

git clone -q "$repo" "$work/source"
git -C "$work/source" tag v9999.0.0
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.file://$work/source.insteadOf" GIT_CONFIG_VALUE_0="$url"
export KEELFLEET_DATA="$work/data" KEELFLEET_PORT="$port"

cd "$work"
sed '$d' "$work/steps.sh" > "$work/setup.sh"
set -x; . "$work/setup.sh"; { set +x; } 2>/dev/null
[ "$(git describe --tags)" = v9999.0.0 ] || fail 'the steps did not pick the latest release'

echo "+ npm start"
set -m; npm start > "$work/server.log" 2>&1 & server=$!; set +m
for _ in $(seq 1 60); do
  if answers; then echo; stop; if answers >/dev/null; then fail 'the server did not stop'; fi; echo "Install check passed on port $port."; exit 0; fi
  kill -0 "$server" 2>/dev/null || fail 'the server exited'
  sleep 0.5
done
fail "no answer from http://127.0.0.1:$port/health within 30 seconds"
