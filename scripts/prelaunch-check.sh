#!/usr/bin/env bash
# Before this repository goes public: is there anything in it, or in its history, that shouldn't be? (K7)
#   1. gitleaks over the full history, merge commits included
#   2. files that must never be tracked: .claude/, CLAUDE.md, .env, keys
#   3. personal paths (<name> in /Users or /home) and personal email addresses, in the files and in the history
# Every problem is printed, and the exit code is 1 when there is one. It reads only and changes nothing.
# Own words to look for too, kept out of this file:  PRELAUNCH_PRIVATE='name|name@example.com' scripts/prelaunch-check.sh
set -u
cd "$(git rev-parse --show-toplevel 2>/dev/null || echo .)" || exit 2
git rev-parse --git-dir >/dev/null 2>&1 || { echo "prelaunch-check: not a git repository" >&2; exit 2; }

bad=0
ok()   { printf '  ok    %s\n' "$1"; }
fail() { bad=$((bad + 1)); printf '  FAIL  %s\n' "$1" >&2; [ -z "${2:-}" ] || printf '%s\n' "$2" | head -n 20 | sed 's/^/          /' >&2; }

echo "Prelaunch check: $(git rev-list --count --all) commits, $(git ls-files | wc -l | tr -d ' ') files"

# A clone with a cut history would pass without being looked at.
[ "$(git rev-parse --is-shallow-repository)" = false ] || fail "this clone has only part of the history: run git fetch --unshallow first"

echo "1. Secrets in the full history (gitleaks)"
leaks="${KEELFLEET_GITLEAKS:-gitleaks}"
if ! command -v "$leaks" >/dev/null 2>&1; then
  fail "gitleaks is not installed, so the history was NOT checked for secrets. Install it (brew install gitleaks) and run this again"
else
  if out=$("$leaks" git --no-banner --redact --log-opts="-m --all" . 2>&1); then ok "gitleaks found nothing"; else fail "gitleaks found something, or didn't run" "$out"; fi
fi

echo "2. Files that must never be tracked"
never='(^|/)\.claude(/|$)|(^|/)CLAUDE(\.local)?\.md$|(^|/)\.env(\.[^/]*)?$|\.(pem|p12|pfx|keystore)$|(^|/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$|(^|/)\.(npmrc|netrc|git-credentials)$'
sample='(^|/)\.env\.(example|sample|template)$'
hits=$(git ls-files | grep -E "$never" | grep -Ev "$sample")
[ -z "$hits" ] && ok "none tracked now" || fail "tracked now" "$hits"
hits=$(git log --all --format= --name-only | sort -u | grep -E "$never" | grep -Ev "$sample")
[ -z "$hits" ] && ok "none in the history" || fail "in the history: deleting them now doesn't take them out" "$hits"

echo "3. Personal paths and email addresses"
# Made-up names used in examples and tests don't count.
fake='(you|me|x|u|a|b|dev|user|someone|somebody|name|username|yourname|ada|alice|bob|sam|jo|runner|node|test|tester|USER|example|<[^>]*>)'
paths='/(Users|home)/[A-Za-z][A-Za-z0-9._-]*'
own_paths() { grep -oE "$paths" | grep -vE "^/(Users|home)/$fake\$" | sort | uniq -c | sort -rn; }
hits=$(git grep -hIE "$paths" -- . | own_paths)
[ -z "$hits" ] && ok "no personal paths in the files" || fail "personal paths in the files (git grep '<path>' shows where)" "$hits"
hits=$(git log --all -m -p --format=%B --no-ext-diff --no-textconv | grep -E '^[^-]' | own_paths)
[ -z "$hits" ] && ok "no personal paths in the history" || fail "personal paths in the history" "$hits"

mail='[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'
private='@([A-Za-z0-9-]+\.)*(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton|protonmail|pm|gmx|web|aol|fastmail|hey|zoho|mail|yandex|qq|163)\.[A-Za-z.]{2,6}$'
hits=$(git grep -hIoE "$mail" -- . | grep -iE "$private" | sort | uniq -c)
[ -z "$hits" ] && ok "no personal email addresses in the files" || fail "personal email addresses in the files" "$hits"
hits=$(git log --all -m -p --format=%B --no-ext-diff --no-textconv | grep -E '^[^-]' | grep -oE "$mail" | grep -iE "$private" | sort | uniq -c)
[ -z "$hits" ] && ok "no personal email addresses in the history's text" || fail "personal email addresses in the history's text" "$hits"
# Who wrote the commits is public too. That can be what you want, so say so once: PRELAUNCH_AUTHORS='that@address'.
hits=$(git log --all --format='%ae%n%ce' | sort | uniq -c | grep -iE "$private" | { if [ -n "${PRELAUNCH_AUTHORS:-}" ]; then grep -vE "${PRELAUNCH_AUTHORS}"; else cat; fi; })
[ -z "$hits" ] && ok "no personal email address among the commit authors" || fail "commit authors with a personal address: everyone will see them. Meant to be public? PRELAUNCH_AUTHORS='<address>' accepts it" "$hits"

if [ -n "${PRELAUNCH_PRIVATE:-}" ]; then
  hits=$(git grep -nIiE "$PRELAUNCH_PRIVATE" -- . ; git log --all -m -p --format='%an %ae %B' | grep -iE "$PRELAUNCH_PRIVATE")
  [ -z "$hits" ] && ok "none of your own words" || fail "your own words (PRELAUNCH_PRIVATE)" "$hits"
fi

echo
if [ "$bad" -gt 0 ]; then echo "NOT READY: $bad problem$([ "$bad" = 1 ] || echo s). Fix them before you publish." >&2; exit 1; fi
echo "Ready: nothing found."
