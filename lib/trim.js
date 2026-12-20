// Command output an agent reads back costs tokens on every later step of its conversation. Two rules (E7):
//   test runs and builds: what failed, and a short tail
//   anything else: at most MAX_LINES lines, from the start and the end
// The full text is kept in a file in the agent's scratch folder, and the cut says where. Pure; bin/trim-output runs it.
const MAX_LINES = 200; const MAX_CHARS = 16000; const TAIL = 20; const LONG = 60;

const RUNS_TESTS = /(?:^|[\s;&|(/])(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|t|build|lint|check|typecheck)[\w:-]*|node\s+(?:\S+\s+)*--test|pytest|py\.test|python[\d.]*\s+-m\s+(?:pytest|unittest)|go\s+(?:test|build|vet)|cargo\s+(?:test|build|check|clippy)|(?:npx\s+)?(?:jest|vitest|mocha|ava|tap|tsc|eslint|playwright|webpack|vite)|make|gradlew?|mvnw?|dotnet\s+(?:test|build)|rspec|rake|phpunit|swift\s+(?:test|build)|ctest|bazel|tox)(?=$|[\s;&|)])/;
// Words that mark a failure, and the ones that only count them ("0 failed", "fail 0").
const FAILS = /\b(?:fail(?:ed|ure|ures|ing)?|error|errors|panic|exception|traceback|assert\w*|expected|received|not ok|undefined reference|fatal)\b|✖|✗|✕|×|●|^\s*E\s{2,}/i;
const NONE = /\b(?:0 (?:fail\w*|errors?)|(?:fail\w*|errors?)[:\s]+0|no errors?)\b/i;
const SUMMARY = /^\s*(?:ℹ|#|=+|Tests?:|Test Suites?:|Tests run|ok\b|FAIL\b|PASS\b.*\d|\d+ (?:passing|failing|passed|failed)|test result:|BUILD|Finished|Found \d+)/i;

const lines = (s) => { const l = String(s || '').split('\n'); if (l.length > 1 && l[l.length - 1] === '') l.pop(); return l; };
const short = (l) => (l.length > 600 ? `${l.slice(0, 500)} … (${l.length - 500} more characters)` : l);
const gap = (n) => `… ${n} line${n === 1 ? '' : 's'} left out …`;

// The lines to keep, as [from, to) ranges in order, joined with a note for each gap.
function pick(all, keep) {
  const out = []; let last = -1;
  for (let i = 0; i < all.length; i++) if (keep[i]) { if (i > last + 1) out.push(gap(i - last - 1)); out.push(short(all[i])); last = i; }
  if (last < all.length - 1) out.push(gap(all.length - 1 - last));
  return out;
}
const ends = (all, max) => { const tail = Math.round(max * 0.4); return all.map((_, i) => i < max - tail || i >= all.length - tail); };
function failures(all, max) {
  const keep = all.map(() => false); let left = max - TAIL;
  for (let i = all.length - TAIL; i < all.length; i++) if (i >= 0) keep[i] = true;
  const add = (i) => { if (i >= 0 && i < all.length && !keep[i] && left > 0) { keep[i] = true; left--; } };
  all.forEach((l, i) => { if (FAILS.test(l) && !NONE.test(l)) for (let j = i - 1; j <= i + 6; j++) add(j); });
  all.forEach((l, i) => { if (SUMMARY.test(l) && l.length < 200 && left > max / 4) add(i); });
  return keep;
}
// Returns { text, cut } where cut is the number of lines left out (0: nothing was changed).
function trim(command, text, { max = MAX_LINES } = {}) {
  const all = lines(text); const tests = RUNS_TESTS.test(String(command || ''));
  if (tests ? all.length <= LONG && String(text).length <= MAX_CHARS : all.length <= max && String(text).length <= MAX_CHARS) return { text: String(text || ''), cut: 0 };
  const keep = tests && all.length > LONG ? failures(all, max) : all.length > max ? ends(all, max) : all.map(() => true);
  let t = pick(all, keep).join('\n');
  if (t.length > MAX_CHARS) { const head = t.slice(0, Math.floor(MAX_CHARS * 0.6)); const tail = t.slice(-Math.floor(MAX_CHARS * 0.35)); t = `${head}\n… ${t.length - head.length - tail.length} characters left out …\n${tail}`; }
  return { text: t, cut: Math.max(1, keep.filter((k) => !k).length), tests };
}
const note = (r, total, file) => `[Keelfleet kept ${r.tests ? 'the failures and the end' : 'the start and the end'} of ${total} lines. ${file ? `The full output is in ${file}: read the part you need with sed -n '<from>,<to>p' or grep.` : 'Run it again with grep or sed -n to see another part.'}]`;
module.exports = { trim, note, lines, RUNS_TESTS, MAX_LINES, MAX_CHARS };
