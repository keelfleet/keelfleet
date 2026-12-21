// The Demo button: running the app a team built.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { demoTurnEnded, demoHow, askForDemo, stopOldDemos, crewDemo };
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const G = require('./git');
const RISK = require('./risk');
const SECRETS = require('./secrets');
const CMDRISK = require('./cmdrisk');
const DEMO = require('./demo');
const DENY = require('./denylist');
const PLAIN = require('./plainfile');
const { now, DEMO_FILE, P, teamOf, RUN_MARK, sessions } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState } = require('./server-push');
const { keelfleetDir, folderMissing, missingError } = require('./server-files');
const { tell } = require('./server-mail');
const { guardCtx, startAgent } = require('./server-start');
const { agentEnv, launch, prepareDemo } = require('./server-launch');
const { mainBranch } = require('./server-merge');
const { startMailed } = require('./server-cards');

function demoHow(p) { return `to show a demo, run crew demo "<command that starts the app; it must listen on $PORT>" [--path </page>] [--examples "<example requests>"] [--notes "<what to look at>"]. Keelfleet runs it from the main branch and keeps it running: don't start it yourself. Leave out npm ci: the packages of the lockfile are installed for you. For something that isn't a server, run it and post what it printed with crew demo --text "<output>".${p.demoCommand ? ` Last time it was: ${p.demoCommand}` : ''}`; }
function askForDemo(p, by) {
  if (p.demo && ['starting', 'running'].includes(p.demo.status)) return;
  p.demo = { status: 'asked', at: now(), by };
}
const demoPids = () => { try { const x = JSON.parse(fs.readFileSync(DEMO_FILE, 'utf8')); return Array.isArray(x) ? x : []; } catch { return []; } };
const startOf = (pid) => { try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim().replace(/\s+/g, ' '); } catch { return ''; } };
function keepDemo(pid, proc) { const start = startOf(proc); fs.writeFileSync(DEMO_FILE, JSON.stringify([...demoPids().filter((x) => x.project !== pid), { project: pid, pid: proc, start }]), { mode: SECRETS.FILE_MODE }); }
function stopOldDemos() {
  let n = 0; for (const d of demoPids()) if (d.start && startOf(d.pid) === d.start) { try { process.kill(-d.pid, 'SIGKILL'); n++; } catch { /* gone */ } }
  fs.rmSync(DEMO_FILE, { force: true }); if (n) logEvent('demo', `Stopped ${n === 1 ? 'a demo' : `${n} demos`} left running when Keelfleet was closed`);
}
function demoTurnEnded(a, s) { // the Captain's reply to a demo request is kept with the project
  const p = P(a.projectId); const d = p && p.demo;
  if (!d || !s.lastSaid || d.status === 'stopped' || d.said || a.id !== (RISK.captainOf(teamOf(p.id)) || {}).id) return;
  d.said = true;
  if (s.lastSaid) p.demoPin = { ...(p.demoPin || {}), at: now(), text: s.lastSaid.slice(0, 6000) };
}
// H10: what the main branch's lockfile still needs installed for a demo, or null. What an earlier demo installed is used again as
// long as nobody changed it (S07). Packages in other folders aren't: an agent can change those, and a lockfile doesn't show it.
const demoFile = (p) => (f) => { // a file of the main branch
  if (!p.git) { try { return PLAIN.readLinked(path.join(p.path, f)); } catch { return null; } }
  const r = G.tryGitRaw(p.path, ['show', `${G.refOf(G.now(mainBranch(p, teamOf(p.id).find((x) => x.isolate))))}:${f}`]); return r.ok ? r.out : null;
};
function demoInstall(p) {
  const scratch = path.join(keelfleetDir(p), 'tmp'); const need = DEMO.needs(demoFile(p)); if (!need) return null;
  if (!p.git) return fs.existsSync(path.join(p.path, 'node_modules')) ? null : need;
  const kept = (() => { try { return PLAIN.read(path.join(scratch, '.demo-modules.lock'), p.path) === need.hash && fs.lstatSync(path.join(scratch, '.demo', 'node_modules')).isDirectory(); } catch { return false; } })();
  return kept && (p.demoPackages || {}).hash === need.hash ? null : need;
}
// One card for everything a demo needs your OK for: a risky command, packages to install, or both.
function askDemo(p, command, info, reasons, need) {
  p.demo = { ...p.demo, ...info, status: 'approval', command, reasons, install: need || undefined, at: now(), error: undefined };
  logEvent('demo', need ? `Demo needs to install packages from ${need.file} (${need.command})${reasons.length ? `, and its command ${reasons.join('; ')}` : ''}: ${command.slice(0, 160)}` : `The demo command needs your OK (it ${reasons.join('; ')}): ${command.slice(0, 160)}`, { projectId: p.id }); pushState();
}
async function launchDemo(p, command, info = {}) {
  const fail = (error, output) => { p.demo = { ...p.demo, status: 'failed', error, output }; logEvent('demo', `The demo didn't start: ${error}`, { projectId: p.id }); pushState(); };
  p.demo = { ...p.demo, ...info, status: 'starting', command, at: now(), error: undefined, reasons: undefined }; pushState(); const me = p.demo; const off = () => !P(p.id) || p.demo !== me; // Stop, or another start, puts another in its place
  const cap = RISK.captainOf(teamOf(p.id));
  try {
    if (!P(p.id)) return;
    const scratch = path.join(keelfleetDir(p), 'tmp'); const had = p.git && p.demoPackages; if (DEMO.busy(p.id)) await DEMO.halt(p.id); if (off()) return; // nothing of the last one runs any more, and its folder has another name, before it is looked at
    const same = !!had && await DEMO.packagesMark(path.join(DEMO.setAside(p.path, scratch), 'node_modules')) === had.mark; if (off()) return;
    const { dir, need } = DEMO.prepare(p.path, scratch, p.git ? G.now(mainBranch(p, teamOf(p.id).find((x) => x.isolate))) : null, same);
    const env = { ...agentEnv(p), KEELFLEET_RUN: `${RUN_MARK}:demo` };
    if (need) {
      if (p.demoInstall !== need.hash) return askDemo(p, command, info, [], need);
      p.demo.installing = need.command; pushState();
      const r = await DEMO.install(p.id, { run: async () => launch(await prepareDemo(p, dir, { install: true }), p, need.command, env, { demo: true }), dir, onSpawn: (pid) => keepDemo(p.id, pid) });
      if (!P(p.id) || r.stopped) return; p.demo.installing = undefined;
      if (!r.ok) return fail(`${need.command} didn't work, so the packages of ${need.file} are missing.`, r.output);
      if (p.git) { DEMO.installed(scratch, need); p.demoPackages = { hash: need.hash, mark: await DEMO.packagesMark(path.join(dir, 'node_modules')) }; if (off()) return; }
    }
    await DEMO.start(p.id, { run: async (port) => launch(await prepareDemo(p, dir, { port }), p, command, { ...env, PORT: String(port), HOST: '127.0.0.1', BROWSER: 'none' }, { demo: true }), dir, onSpawn: (pid) => keepDemo(p.id, pid), onChange: (c) => {
      if (!P(p.id)) return;
      if (c.status === 'running') {
        const url = `http://localhost:${c.port}${/^\//.test(p.demo.path || '') ? p.demo.path : ''}`;
        p.demo = { ...p.demo, status: 'running', port: c.port, url, output: c.output, at: now() }; p.demoCommand = command;
        p.demoPin = { ...(p.demoPin || {}), at: now(), url, command, examples: p.demo.examples, notes: p.demo.notes };
        logEvent('demo', `Demo running at ${url}`, { projectId: p.id }); pushState();
      } else if (c.status === 'failed') { fail(c.error, c.output); if (cap) tell(cap, `The demo command "${command}" didn't work: ${c.error}${c.output ? ` Its last output: ${c.output.slice(-600)}` : ''} Try crew demo again with a command that works.`); } else { p.demo = { ...p.demo, status: 'stopped', error: c.error, output: c.output }; logEvent('demo', `The demo stopped. ${c.error || ''}`.trim(), { projectId: p.id }); pushState(); }
    } });
  } catch (e) { fail(e.message); }
}
// Judged as if the demo's folder were the whole project: it runs what is on the main branch and nothing else.
function demoRisk(p, command) {
  const dir = p.git ? path.join(keelfleetDir(p), 'tmp', '.demo') : p.path;
  return CMDRISK.assess({ tool: 'command', command }, { cwd: dir, roots: [dir], project: dir, sharedFolder: true, env: {} });
}
function crewDemo(a, p, b, text, ok, fail) {
  if (a.level !== 'manager') return fail(403, 'Only the Captain shows demos. Tell the Captain how to run it instead.');
  if (b.demoText) { p.demoPin = { ...(p.demoPin || {}), at: now(), text: String(b.demoText).slice(0, 6000) }; if (p.demo && p.demo.status === 'asked') p.demo = { ...p.demo, status: 'shown', said: true }; logEvent('demo', `${a.name} posted a demo`, { projectId: p.id, agentId: a.id }); return ok('Pinned in the project for the human.'); }
  if (!text) return fail(400, 'usage: crew demo "<command>" [--path /page] [--examples "<requests>"] [--notes "<what to look at>"], or crew demo --text "<output>"');
  const mine = sessions.get(a.id); if (mine && mine.fromYou && (!p.demo || ['stopped', 'shown', 'failed'].includes(p.demo.status))) askForDemo(p, 'You'); // the human's message started this turn
  if (!p.demo || ['stopped', 'shown'].includes(p.demo.status)) return fail(409, 'The human hasn\'t asked for a demo. They start one with the Demo button.');
  if (p.demo.status === 'starting') return fail(409, 'A demo is already starting.');
  const info = { path: b.path ? String(b.path).slice(0, 300) : undefined, examples: b.examples ? String(b.examples).slice(0, 4000) : undefined, notes: b.notes ? String(b.notes).slice(0, 4000) : undefined, said: false };
  const at = p.git ? path.join(keelfleetDir(p), 'tmp', '.demo') : p.path; const off = DENY.hit({ command: text }, { ...guardCtx(a, p, at), own: [at] }); // G16: the same places as for an agent's own commands
  if (off) { logEvent('flag', `Refused: ${a.name}'s demo command would touch ${off}`, { agentId: a.id, projectId: p.id }); return fail(403, DENY.message(off)); }
  const locked = demoInstall(p); const command = DEMO.needs(demoFile(p)) ? DEMO.withoutInstall(text) : text;
  const v = demoRisk(p, command); const risky = v.level === 'high' && command !== p.demoCommand; const need = locked && p.demoInstall !== locked.hash ? locked : null;
  if (risky || need) {
    askDemo(p, command, info, risky ? v.reasons : [], need);
    return ok(`${need ? `The packages of ${need.file} have to be installed first` : 'That command is risky'}, so the human has to approve it. End your turn.`);
  }
  launchDemo(p, command, info);
  return ok('Starting the demo from the main branch. The human gets the link as soon as it answers; if it fails you are told why. End your turn.');
}
app.post('/api/projects/:id/demo', (req, res) => { // { command? }: without one, the last command that worked, or the Captain finds it
  const p = P(req.params.id); if (!p) return res.status(404).end();
  if (folderMissing(p)) return res.status(409).json({ error: missingError(p) });
  if (p.demo && ['starting', 'running'].includes(p.demo.status)) return res.json({ demo: p.demo });
  const b = req.body || {}; const command = String(b.command || (b.ask ? '' : p.demoCommand) || '').trim();
  if (command) { p.demo = { at: now(), by: 'You', path: p.demo && p.demo.path, examples: p.demoPin && p.demoPin.examples, notes: p.demoPin && p.demoPin.notes }; const need = demoInstall(p); if (need && p.demoInstall !== need.hash) askDemo(p, command, {}, [], need); else launchDemo(p, command); return res.json({ demo: p.demo }); }
  const cap = RISK.captainOf(teamOf(p.id));
  if (!cap) return res.status(409).json({ error: 'There is no Captain to work out how to run it. Give the command yourself, for example: npm start', needsCommand: true });
  askForDemo(p, 'You');
  const ask = `The human wants a demo. Find out how the app on the main branch is started, then ${demoHow(p)}`;
  if (!tell(cap, ask)) { if (cap.paused) { p.demo = undefined; return res.status(409).json({ error: `${cap.name} is paused. Resume it, or give the command yourself.`, needsCommand: true }); } startMailed(cap) || startAgent(cap, { resume: true, note: ask }); }
  logEvent('demo', `You asked for a demo; ${cap.name} is setting it up`, { projectId: p.id });
  pushState(); res.json({ demo: p.demo });
});
app.post('/api/projects/:id/demo/:action', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const d = p.demo;
  if (req.params.action === 'approve') { if (!d || d.status !== 'approval') return res.status(409).json({ error: 'No demo is waiting for your OK.' }); if (!req.body || req.body.at !== d.at) return res.status(409).json({ error: 'This demo changed since you looked, so nothing was started. Read it again, then press the button.' }); /* your OK counts only for the demo you saw */ if (d.install) p.demoInstall = d.install.hash; p.demo = { ...d, install: undefined }; launchDemo(p, d.command); }
  else if (req.params.action === 'stop') { DEMO.stop(p.id); if (d) { p.demo = { ...d, status: 'stopped', error: undefined }; logEvent('demo', 'You stopped the demo', { projectId: p.id }); } }
  else return res.status(400).json({ error: 'unknown action' });
  pushState(); res.json({ demo: p.demo });
});
