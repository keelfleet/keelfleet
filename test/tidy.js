// Loaded before every test file (see package.json): removes the temporary folders it made when it ends, so they don't pile
// up by the thousand. KEELFLEET_KEEP_TMP=1 keeps them, to look at after a failure.
const fs = require('fs');
const path = require('path');

// A test that loads a part of the server gets a data folder of its own, never yours.
if (!process.env.KEELFLEET_DATA) process.env.KEELFLEET_DATA = path.join(require('os').tmpdir(), `kf-test-data-${process.pid}`);
if (!process.env.KEELFLEET_KEEP_TMP) {
  const made = []; const make = fs.mkdtempSync;
  fs.mkdtempSync = (...args) => { const d = make(...args); made.push(path.resolve(String(d))); return d; };
  process.on('exit', () => { for (const d of made.flatMap((x) => [x, `${x}-moved`])) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 2 }); } catch { /* still in use: the system clears it */ } } });
}
