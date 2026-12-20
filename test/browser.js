// A small headless-Chrome driver for the browser tests (test/browser.test.js), over the DevTools protocol.
// It finds Chrome or Chromium (CHROME_PATH, or the usual install locations); when there is none, findChrome()
// returns null and the tests skip. Each launch uses a fresh, temporary profile that is removed on close.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const env = process.env.CHROME_PATH;
  if (env) return fs.existsSync(env) ? env : null;
  const mac = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  for (const p of mac) if (fs.existsSync(p)) return p;
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try { const p = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); if (p) return p; } catch { /* not installed */ }
  }
  return null;
}

async function launch(chrome, { width = 1280, height = 900 } = {}) {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-chrome-'));
  // --no-sandbox only on Linux CI runners, where Chrome's sandbox can't start; these tests only open our own local page.
  const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--disable-extensions', `--window-size=${width},${height}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'];
  const proc = spawn(chrome, args, { stdio: 'ignore' });
  const portFile = path.join(prof, 'DevToolsActivePort');
  let port = null;
  for (let i = 0; i < 100 && !port; i++) { try { port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]) || null; } catch { /* not yet */ } if (!port) await sleep(100); }
  if (!port) { proc.kill('SIGKILL'); throw new Error('Chrome did not start'); }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); setTimeout(() => j(new Error('DevTools did not answer')), 10000); });
  let n = 0; const waiters = new Map(); const errors = []; const dialogs = [];
  let answerDialogs = true;
  ws.on('message', (m) => {
    const msg = JSON.parse(m);
    if (msg.id && waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); return; }
    if (msg.method === 'Page.javascriptDialogOpening') { dialogs.push(msg.params.message); ws.send(JSON.stringify({ id: ++n, method: 'Page.handleJavaScriptDialog', params: { accept: answerDialogs } })); }
    else if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception ? msg.params.exceptionDetails.exception.description : msg.params.exceptionDetails.text);
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n; const t = setTimeout(() => reject(new Error(`${method}: no reply`)), 20000);
    waiters.set(id, (r) => { clearTimeout(t); return r.error ? reject(new Error(`${method}: ${r.error.message}`)) : resolve(r.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const page = {
    errors, dialogs,
    answerDialogs(yes) { answerDialogs = yes; },
    async go(url) { await send('Page.navigate', { url }); await sleep(300); await page.until('document.readyState === "complete"'); },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
      return r.result.value;
    },
    async until(expr, ms = 8000) {
      const end = Date.now() + ms;
      for (;;) { if (await page.eval(`return !!(${expr})`)) return; if (Date.now() > end) throw new Error(`timed out waiting for: ${expr}`); await sleep(100); }
    },
    size: (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }),
    async shot() { return Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'); },
    async close() { try { ws.close(); } catch { /* closed */ } proc.kill('SIGTERM'); await sleep(200); fs.rmSync(prof, { recursive: true, force: true }); },
  };
  return page;
}

module.exports = { findChrome, launch, sleep };
