// Skills per role: which ones an agent gets, and how it gets them.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { countHeld, skillText, taskKinds, reviewKinds, shq, guardFile, loadSkills, skillsOf, useSkill, shelf };
const fs = require('fs');
const path = require('path');
const ENGINESLIB = require('./engines');
const SECRETS = require('./secrets');
const SKILLS = require('./skills');
const SKILLENG = require('./skillengines');
const { life, SK, ENGINES, DATA_DIR, skillsLoaded, P, state, save } = require('./server-state');
const { keelfleetDir, scratchDir } = require('./server-files');
const { takesMail } = require('./server-mail');
const { chatBlocker } = require('./server-chat');

function shelf(p) { return { id: p.id, dir: keelfleetDir(p) }; }
function countHeld() { life.heldNow = SK.held().map((h) => h.projectId || null); }
// How this agent gets its skills: its engine loads them from its worktree, or Keelfleet puts the text in the brief.
function skillPlan(a, p, cwd = a.cwd) {
  const skills = SK.forAgent(a, shelf(p)); const e = ENGINES[a.engine] || {}; const brief = (why) => ({ skills, how: skills.length ? 'brief' : 'none', why, copies: {} });
  if (!takesMail(a)) return { skills: [], how: 'none', why: 'Keelfleet gives this program no briefings, so no skills either.', copies: {} };
  if (!SKILLENG.FOLDER[a.engine]) return brief(`${e.label || a.engine} can't load skills by itself.`);
  if (!a.isolate || !p.git || cwd === p.path) return brief('It works in the project folder itself, where its skills would mix with yours.');
  if ((e.overridden || []).includes('flags') || ((e.overridden || []).some((k) => ['start', 'chatStart'].includes(k)) && !String(e[a.mode === 'chat' ? 'chatStart' : 'start'] || '').includes('{flags}'))) return brief('Your engines.json sets its command.');
  if (a.engine === 'claude') {
    const h = e.cliHelp !== undefined ? e.cliHelp : ENGINESLIB.helpOf('claude'); if (!/--tools\b/.test(h) || !/--settings\b/.test(h)) return brief('This Claude Code version is too old for it.');
    if (a.tools !== 'all' && SKILLENG.claudePlugins([p.path, ...(cwd ? [cwd] : [])])) return brief('You use Claude Code plugins, whose own skills could not be kept apart.');
  }
  return { skills, how: 'native', copies: {} };
}
function guardFile(a) { return path.join(DATA_DIR, 'skill-copies', `${a.id}.json`); } // what bin/skill-guard compares with
function shq(x) { return `'${String(x).replace(/'/g, `'\\''`)}'`; }
function loadSkills(a, p, cwd) {
  const x = skillPlan(a, p, cwd); const sub = SKILLENG.FOLDER[a.engine];
  if (sub && cwd && cwd !== p.path) {
    const others = a.engine === 'claude' ? SKILLENG.claudeOthers([p.path, cwd, keelfleetDir(p)]) : [];
    try { x.copies = SKILLS.place(cwd, sub, x.how === 'native' ? x.skills : [], others, p.path); x.others = others; } catch (e) { if (x.how === 'native') Object.assign(x, { how: x.skills.length ? 'brief' : 'none', why: `Its skill folder can't be used: ${e.message}.` }); }
  }
  if (a.engine === 'claude' && x.how === 'native' && cwd) SECRETS.writePrivate(guardFile(a), JSON.stringify({ only: a.tools !== 'all', root: path.join(cwd, sub), copies: Object.fromEntries(Object.keys(x.copies).map((n) => [n, SKILLS.hashFolder(path.join(cwd, sub, n))])) }));
  skillsLoaded.set(a.id, x); return x;
}
function skillsOf(a, p) { return skillsLoaded.get(a.id) || skillPlan(a, p); }
// What kind of step this is, for the skills Keelfleet picks itself.
function taskKinds(a, t) { return t.top ? ['goal', 'help'] : t.reviewNote ? ['fix', 'build'] : a.roleKey === 'lead' ? [t.design ? 'design' : 'build', 'first'] : ['build']; }
function reviewKinds(a, t) { return a.roleKey === 'qa' ? ['test', ...((t.files || []).some((f) => /\.(html?|css|jsx|tsx|vue|svelte)$/i.test(f)) ? ['web'] : [])] : ['review', ...(!t.design && t.risk && (t.risk.hard || (t.risk.areas || []).length || ['high', 'large'].includes(t.risk.level)) ? ['risky'] : [])]; }
function skillText(a, t, kinds) {
  const p = P(a.projectId); const x = skillsOf(a, p); if (x.how !== 'brief' || !t) return '';
  const pick = SKILLS.match(x.skills, { kinds, text: `${t.title} ${t.detail || ''} ${(t.files || []).join(' ')}` }); if (!pick.length) return '';
  const chat = a.mode === 'chat' && !chatBlocker(a); const at = scratchDir(p, a); let copies = {}; const files = pick.filter((s) => !chat || s.files.length > 1);
  try { fs.mkdirSync(at, { recursive: true }); copies = SKILLS.place(at, 'skills', files, [], p.path); } catch { if (!chat) return ''; }
  const dirs = Object.fromEntries(Object.entries(copies).map(([as, n]) => [n, path.join(at, 'skills', as)])); for (const s of pick) useSkill(a, s.name, t);
  return chat ? `\n\n${SKILLS.briefText(pick, dirs)}` : ` How to go about it is in ${Object.values(dirs).map((d) => path.join(d, 'SKILL.md')).join(' and ')}: read that first.`;
}
function useSkill(a, name, t) {
  if (t && !(t.skills || []).some((x) => x.name === name && x.id === a.id)) { t.skills = [...(t.skills || []), { name, id: a.id, by: a.name }].slice(-30); state.skillUse = { ...(state.skillUse || {}), [name]: ((state.skillUse || {})[name] || 0) + 1 }; save(); }
}
