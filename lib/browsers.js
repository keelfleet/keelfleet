// S13: the browsers that may use the dashboard. The access token itself is only for signing in: a browser trades it for a key of
// its own, which ends after 30 days without use. Keelfleet keeps only a hash of each key, made with the token: with another
// token, also one put into its file by hand, no key works any more.
// Not a cookie: a browser sends those to every port of this computer, so also to the demo an agent started.
const crypto = require('crypto');
const fs = require('fs');
const { writePrivate } = require('./secrets');

const DAYS = 30; const MOST = 50; const HOUR = 3600e3;
function createBrowsers(file, token, { now = Date.now } = {}) {
  const hash = (key) => crypto.createHmac('sha256', String(token())).update(String(key)).digest('hex');
  let list = new Map(); // hash -> last used
  try { for (const [h, at] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) if (/^[0-9a-f]{64}$/.test(h) && Number.isFinite(at)) list.set(h, at); } catch { /* none yet */ }
  const save = () => { try { writePrivate(file, JSON.stringify(Object.fromEntries(list))); } catch (e) { console.error('browser keys:', e.message); } };
  const over = (at) => now() - at > DAYS * 24 * HOUR;
  return {
    open() { const key = crypto.randomBytes(24).toString('hex'); list.set(hash(key), now()); list = new Map([...list].filter(([, at]) => !over(at)).sort((a, b) => b[1] - a[1]).slice(0, MOST)); save(); return key; },
    ok(key) { // looked up by its hash, so how long it takes says nothing about the key
      if (typeof key !== 'string' || key.length !== 48) return false; const h = hash(key); const at = list.get(h); if (at === undefined) return false;
      if (over(at)) { list.delete(h); save(); return false; } if (now() - at > HOUR) { list.set(h, now()); save(); } return true;
    },
    clear() { list.clear(); save(); },
  };
}
module.exports = { createBrowsers };
