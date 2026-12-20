#!/usr/bin/env node
// Q04: what package-lock.json may bring in: packages from the npm registry only, each with its checksum, and code that runs
// while installing only from the packages named here. CI runs this before npm ci. Usage: node scripts/deps-check.js [lockfile]
const fs = require('fs');
const path = require('path');

const MAY_RUN = ['@homebridge/node-pty-prebuilt-multiarch']; // the terminal: its installer fetches or builds the native part
const REGISTRY = 'https://registry.npmjs.org/';
function problems(lock) {
  const out = []; if (!lock || !lock.packages || !(lock.lockfileVersion >= 2)) return ['the lockfile can\'t be read'];
  for (const [at, p] of Object.entries(lock.packages)) {
    if (!at) continue; const name = at.split('node_modules/').pop();
    if (p.link || !String(p.resolved || '').startsWith(REGISTRY)) out.push(`${name}: not from the npm registry (${p.resolved || 'a folder'})`);
    else if (!String(p.resolved).startsWith(`${REGISTRY}${name}/-/`)) out.push(`${name}: it is another package (${p.resolved})`);
    if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(p.integrity || '')) out.push(`${name}: no sha512 checksum`);
    if (p.hasInstallScript && !MAY_RUN.includes(name)) out.push(`${name}: runs a script while installing. Look at it, then name it in scripts/deps-check.js`);
  }
  return out;
}
if (require.main === module) {
  let lock = null; try { lock = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'package-lock.json'), 'utf8')); } catch { /* said below */ }
  const bad = problems(lock); for (const b of bad) console.error(b); if (bad.length) process.exit(1); console.log(`${Object.keys(lock.packages).length - 1} packages, all from the npm registry with a checksum.`);
}
module.exports = { problems };
