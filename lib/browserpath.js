// Where a browser is (J2): looked up once by Keelfleet, so no agent has to search your computer for one. KEELFLEET_BROWSER
// wins; otherwise the usual places of Chrome, Chromium and Edge. null: there is none, and QA skips the browser check.
const fs = require('fs');
const path = require('path');
const os = require('os');

function places(platform, env, home) {
  if (platform === 'darwin') return ['Google Chrome', 'Chromium', 'Microsoft Edge'].flatMap((n) => ['/Applications', path.posix.join(home, 'Applications')].map((d) => `${d}/${n}.app/Contents/MacOS/${n}`));
  if (platform === 'win32') return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean).flatMap((d) => ['Google\\Chrome\\Application\\chrome.exe', 'Chromium\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe'].map((x) => `${d}\\${x}`));
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
  return ['/usr/bin', '/usr/local/bin', '/snap/bin', ...String(env.PATH || '').split(':').filter((d) => d.startsWith('/'))].flatMap((d) => names.map((n) => `${d}/${n}`));
}
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
function detect({ platform = process.platform, env = process.env, home = os.homedir(), exists = isFile } = {}) {
  const mine = String(env.KEELFLEET_BROWSER || '').trim();
  if (/^(off|none|no|0|false)$/i.test(mine)) return null;
  if (mine) return exists(mine) ? mine : null; // named and not there: better none than another one
  return places(platform, env, home).find(exists) || null;
}
// One line for the brief of whoever tests.
const text = (found) => (found ? 'A browser for headless checks is at $KEELFLEET_BROWSER: in a script, start process.env.KEELFLEET_BROWSER. Never look for another one.'
  : 'There is no browser on this computer: skip checks that need one, don\'t look for or install one, and write "Browser check: skipped, no browser" in your verdict.');
module.exports = { detect, places, text };
