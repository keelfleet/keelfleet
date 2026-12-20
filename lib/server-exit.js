// When an agent's CLI has ended: the same steps for one that ran in a terminal and for one in chat mode (Q17).
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { sessionEnded };
const fs = require('fs');
const path = require('path');
const { lostConversation, INSTALL_HELP } = require('./engines');
const SC = require('./screen');
const SECRETS = require('./secrets');
const { sessions, A, now, LOG_DIR } = require('./server-state');
const { wsSend, logEvent, pushState } = require('./server-push');
const { notesFile } = require('./server-files');
const { appendLog, returnMail } = require('./server-mail');
const { startAgent, failAgent } = require('./server-start');
const { sweepPrompts } = require('./server-requests');
const { closePrompts } = require('./server-captain');
const { endProcs } = require('./server-procs');
const { currentTask } = require('./server-tasks');

// said: what the CLI wrote last. tail: its last lines, for the error. missing: the shell didn't find it.
// What differs per kind: lost() notes that there was no conversation to continue, ended() that it stopped, and instead(again)
// may start it in another way (true: it did, so this is no failure).
function sessionEnded(a, p, engine, s, exitCode, { said, tail, missing, lost, ended, instead }) {
  try { fs.writeFileSync(path.join(LOG_DIR, `${a.id}.screen`), JSON.stringify({ at: now(), data: SC.serialize(s.screen) }), { mode: SECRETS.FILE_MODE }); } catch { /* ignore */ }
  if (sessions.get(a.id) === s) sessions.delete(a.id); if (s.box) s.box.close();
  returnMail(a, s);
  a.status = 'stopped'; a.lastOutputAt = s.lastOutputAt; endProcs(a, 'it stopped', true);
  closePrompts(a.id, 'agent stopped'); sweepPrompts();
  const early = now() - s.startedAt < 20000;
  const tellTabs = () => { for (const ws of s.clients) wsSend(ws, JSON.stringify({ type: 'exit', agentId: a.id, exitCode })); pushState(); };
  const again = (opts) => { tellTabs(); setTimeout(() => { if (A(a.id)) startAgent(a, { task: s.task || currentTask(a), ...opts }); }, 300); };
  // The CLI had no conversation to continue: start it fresh with its briefing (which points it to its
  // notes and the shared memory) instead of failing. A fresh start never resumes, so this can't loop.
  if (s.usedResume && early && !s.stopRequested && lostConversation(said)) {
    lost();
    logEvent('agent', `${a.name} had no conversation to continue, so it was started fresh with its notes and briefing`, { agentId: a.id, projectId: a.projectId });
    const fresh = `Your previous conversation could not be found, so you were started fresh. Your notes at ${notesFile(p, a)} say where you were: check git status and git log in your branch, then continue your task.`;
    return again({ note: [fresh, s.note].filter(Boolean).join('\n\n') });
  }
  if (!s.stopRequested && instead && instead(again)) return;
  if (exitCode !== 0 && early && !s.stopRequested) {
    failAgent(a, missing ? `${engine.label} is not installed or not on your PATH. ${INSTALL_HELP[a.engine] || ''}`.trim() : `It exited right after starting (code ${exitCode}): ${tail}`);
  } else logEvent('agent', `${a.name} stopped`, { agentId: a.id, projectId: a.projectId });
  if (ended) ended();
  appendLog(a.id, `\r\n\x1b[2m── exited (${exitCode}) ${new Date().toLocaleString()} ──\x1b[0m\r\n`);
  tellTabs();
  if (s.onExitOnce) setTimeout(s.onExitOnce, 300); // Restart: it starts again, now that it has ended
}
