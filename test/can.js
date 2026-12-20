// What the computer the tests run on can do. A test that needs more than that is skipped with the reason, instead of failing for something
// Keelfleet doesn't do. KEELFLEET_REQUIRE_TOOLS=1 and KEELFLEET_REQUIRE_BROWSER=1 (CI) make it fail after all, so nothing is skipped quietly there.
const { spawnSync } = require('child_process');
const os = require('os');
const path = require('path');
const { TMP } = require('./harness');

// false, or why a Unix socket can't be opened (some containers forbid it). Asked in a process of its own, with a short path: they may have 104 characters.
function noSockets() {
  if (process.env.KEELFLEET_REQUIRE_TOOLS === '1') return false;
  const at = path.join(TMP, `kf-can-${process.pid}.sock`);
  const r = spawnSync(process.execPath, ['-e', 'const s = require("net").createServer(); s.on("error", (e) => { console.log(e.code); process.exit(1); }); s.listen(process.argv[1], () => s.close())', at], { encoding: 'utf8', timeout: 20000 });
  return r.status === 0 ? false : `no Unix sockets on this computer (${String(r.stdout).trim() || r.signal || r.status})`;
}
// false, or why the browser tests can't run: no Chrome, or one that doesn't start (no shared memory, missing libraries, a container's rules).
function noBrowser(chrome) {
  if (!chrome) return 'no Chrome or Chromium found (set CHROME_PATH)';
  if (process.env.KEELFLEET_REQUIRE_BROWSER) return false;
  const prof = require('fs').mkdtempSync(path.join(os.tmpdir(), 'keelfleet-chrome-'));
  const r = spawnSync(chrome, ['--headless=new', `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox'] : []), '--dump-dom', 'data:text/html,<p>ready</p>'], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  return /ready/.test(r.stdout || '') ? false : `Chrome is installed but doesn't start here (${r.error ? r.error.code : r.signal || `exit code ${r.status}`})`;
}
// false, or which of these programs is missing or can't run here: ps and lsof tell what agents left running. A small container has neither.
const asked = new Map(); const ASK = { ps: ['-A', '-o', 'pid='], lsof: ['-v'] };
function lacks(...names) {
  if (process.env.KEELFLEET_REQUIRE_TOOLS === '1') return false;
  for (const n of names) { if (!asked.has(n)) { const r = spawnSync(n, ASK[n], { stdio: 'ignore', timeout: 20000 }); asked.set(n, r.error ? `can't run ${n} on this computer (${r.error.code})` : false); } if (asked.get(n)) return asked.get(n); }
  return false;
}
const noParents = () => (process.platform === 'linux' && require('fs').existsSync('/proc/self/stat') ? false : lacks('ps')); // who started whom: Linux also tells without ps
module.exports = { noSockets, noBrowser, lacks, noParents };
