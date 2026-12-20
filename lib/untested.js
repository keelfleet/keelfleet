// Which changed code files does no automated test name? (J3) A hint, not a measure: a file can be covered through another
// one, and QA says so. It reads names in test files only; nothing is run.
const fs = require('fs');
const path = require('path');
const { kindOf } = require('./risk');
const { readLinked } = require('./plainfile');

const CODE = /\.([mc]?[jt]sx?|py|rb|go|rs|java|kt|php|cs|swift|vue|svelte)$/i;
const CONFIG = /(^|\/)[^/]*\.config\.[mc]?[jt]s$|\.d\.ts$/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// files: changed paths. tests: { path: text } of the project's test files.
function untested(files, tests) {
  const all = Object.entries(tests);
  return files.filter((f) => CODE.test(f) && !CONFIG.test(f) && kindOf(f) === 'code').filter((f) => {
    const name = path.posix.basename(f); const stem = name.replace(/\.[^.]+$/, ''); const dir = path.posix.basename(path.posix.dirname(f));
    // A test of its own (app.test.js, test_app.py), or one that loads it: './app.js', "../src/app", from app import.
    const named = new RegExp(`(^|[/'"\`])${esc(name)}['"\`]|/${esc(stem)}['"\`]|\\b(from|import)\\s+[\\w.]*\\b${esc(stem)}\\b`);
    const index = /^(index|mod|__init__|main)$/.test(stem) && dir !== '.' ? new RegExp(`/${esc(dir)}/?['"\`]`) : null;
    return !all.some(([p, text]) => new RegExp(`(^|[._-])${esc(stem)}([._-]|$)`).test(path.posix.basename(p).replace(/\.[^.]+$/, '')) || named.test(text) || (index && index.test(text)));
  });
}
// The test files of a folder, from the list git has: { path: text }.
function testsIn(dir, paths) {
  const out = {}; let n = 0;
  for (const p of paths) { if (kindOf(p) !== 'test' || n > 400) continue; n++; try { const f = path.join(dir, p); if (fs.statSync(f).size < 1e6) out[p] = readLinked(f); } catch { /* gone */ } }
  return out;
}
const says = (text) => /\b(no|without( any)?) (automated )?tests?\b|\buntested\b/i.test(String(text || ''));
// The same without holding up the server: it reads and compares a file at a time.
async function untestedIn(dir, files, paths) {
  const rest = () => new Promise((r) => setImmediate(r)); const tests = {}; const out = [];
  for (const p of paths.filter((x) => kindOf(x) === 'test').slice(0, 400)) { Object.assign(tests, testsIn(dir, [p])); await rest(); }
  for (const f of files) { out.push(...untested([f], tests)); await rest(); }
  return out;
}
module.exports = { untested, untestedIn, testsIn, says };
